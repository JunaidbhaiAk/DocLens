import type { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  publishStreamCancel,
  publishStreamTick,
  streamCancelChannel,
  subscribeStreamChannel,
} from "./streamSignals.js";

export type StreamEventName = "stream" | "token" | "status" | "final" | "stopped" | "error";
export type StreamEmitter = (event: StreamEventName, data: unknown) => void;

export const STREAM_STALE_MS = 30_000;
const STREAM_HEARTBEAT_INTERVAL_MS = 5_000;
export const STREAM_INTERRUPTED_MESSAGE = "The answer was interrupted. Please try again.";
export const STREAM_SOURCE_DELETED_MESSAGE =
  "A source document was deleted while answering. Please ask again.";

const activeControllers = new Map<string, AbortController>();
const inFlightStreams = new Set<Promise<void>>();

// Only a completed answer is replayed after it ends. Other outcomes keep no document text or titles.
const NO_ANSWER_TEXT = { content: "", stages: [] };

function expiresAtFromNow(): Date {
  return new Date(Date.now() + env.STREAM_TTL_MINUTES * 60_000);
}

export function trackStreamPromise(promise: Promise<void>): void {
  inFlightStreams.add(promise);
  void promise.finally(() => {
    inFlightStreams.delete(promise);
  });
}

export function abortLocalStream(streamId: string, reason = "Cancelled by user"): boolean {
  const controller = activeControllers.get(streamId);
  if (!controller || controller.signal.aborted) {
    return false;
  }
  controller.abort(reason);
  return true;
}

export function abortAllLocalStreams(reason = "Server shutting down"): void {
  for (const [id, controller] of activeControllers.entries()) {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
    logger.info({ streamId: id }, "Aborting active chat stream");
  }
}

/** Marks locally owned RUNNING streams INTERRUPTED during shutdown timeout so readers fail fast. */
export async function markActiveLocalStreamsInterrupted(): Promise<void> {
  const ids = [...activeControllers.keys()];
  if (ids.length === 0) return;
  await prisma.answerStream
    .updateMany({
      where: { id: { in: ids }, status: "RUNNING" },
      data: {
        status: "FAILED",
        ...NO_ANSWER_TEXT,
        errorCode: "INTERRUPTED",
        errorMessage: STREAM_INTERRUPTED_MESSAGE,
        expiresAt: expiresAtFromNow(),
      },
    })
    .catch(() => undefined);
  await Promise.allSettled(ids.map((id) => publishStreamTick(id)));
}

export async function waitForActiveStreams(timeoutMs = 55_000): Promise<boolean> {
  if (inFlightStreams.size === 0) return false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      Promise.allSettled([...inFlightStreams]).then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface AnswerStreamSession {
  readonly streamId: string;
  readonly userMessageId: string;
  readonly signal: AbortSignal;
  readonly emit: StreamEmitter;
  attachWriter(writer: StreamEmitter | null): void;
  wasCancelled(): Promise<boolean>;
  flushNow(): Promise<void>;
  complete(
    save: (tx: Prisma.TransactionClient) => Promise<Record<string, unknown> & { messageId: string }>,
  ): Promise<boolean>;
  fail(
    code: string,
    message: string,
    saveError?: (tx: Prisma.TransactionClient) => Promise<{ messageId: string }>,
  ): Promise<void>;
  markStopped(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Creates the user Message, updates Conversation metadata, and creates the AnswerStream row in one
 * transaction. Generation uses the returned AbortSignal (detached from the HTTP socket).
 */
export async function createAnswerStreamSession(params: {
  userId: string;
  conversationId: string;
  conversationTitle: string | null;
  question: string;
}): Promise<AnswerStreamSession> {
  const { userId, conversationId, conversationTitle, question } = params;
  const now = new Date();
  const initialExpiry = expiresAtFromNow();

  const { userMessage, stream } = await prisma.$transaction(async (tx) => {
    const msg = await tx.message.create({
      data: { conversationId, userId, role: "USER", content: question, status: "COMPLETE" },
      select: { id: true },
    });
    await tx.conversation.update({
      where: { id: conversationId },
      data: { title: conversationTitle ?? question.slice(0, 60), updatedAt: now },
    });
    const created = await tx.answerStream.create({
      data: {
        userId,
        conversationId,
        userMessageId: msg.id,
        status: "RUNNING",
        heartbeatAt: now,
        expiresAt: initialExpiry,
      },
      select: { id: true },
    });
    return { userMessage: msg, stream: created };
  });

  const streamId = stream.id;
  const controller = new AbortController();
  activeControllers.set(streamId, controller);

  let writer: StreamEmitter | null = null;
  let closed = false;
  let settled = false;
  let content = "";
  const stages: unknown[] = [];
  let seq = 0;
  let dirty = false;
  let flushing: Promise<void> | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeCancel: (() => void) | null = null;

  void subscribeStreamChannel(streamCancelChannel(streamId), () => {
    abortLocalStream(streamId);
  }).then((unsub) => {
    if (closed) {
      unsub();
    } else {
      unsubscribeCancel = unsub;
    }
  });

  const writeLive = (event: StreamEventName, data: unknown) => {
    if (!writer || closed) return;
    writer(event, data);
  };

  const runFlush = async (): Promise<void> => {
    if (closed || settled || !dirty) return;
    dirty = false;
    seq += 1;
    const snapContent = content;
    const snapStages = [...stages];
    const snapSeq = seq;
    try {
      const updated = await prisma.answerStream.updateMany({
        where: { id: streamId, userId, status: "RUNNING" },
        data: {
          content: snapContent,
          stages: snapStages as Prisma.InputJsonValue,
          seq: snapSeq,
          heartbeatAt: new Date(),
        },
      });
      if (updated.count === 0) {
        abortLocalStream(streamId, "Stream no longer running");
        return;
      }
      const row = await prisma.answerStream.findUnique({
        where: { id: streamId },
        select: { cancelRequested: true },
      });
      if (row?.cancelRequested) {
        abortLocalStream(streamId);
        return;
      }
      await publishStreamTick(streamId);
    } catch (err) {
      // Mark dirty so the next tick retries flushing; never lose buffered text on a blip.
      dirty = true;
      const errName = err instanceof Error ? err.name : "UnknownError";
      logger.warn({ streamId, errName }, "Failed to flush answer stream");
    }
  };

  const flushNow = async (): Promise<void> => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (flushing) {
      await flushing;
    }
    if (dirty && !settled && !closed) {
      flushing = runFlush().finally(() => {
        flushing = null;
      });
      await flushing;
    }
  };

  const scheduleFlush = () => {
    if (flushTimer || closed || settled) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushNow();
    }, env.STREAM_FLUSH_MS);
    flushTimer.unref?.();
  };

  const heartbeatTimer = setInterval(() => {
    if (closed || settled) return;
    void prisma.answerStream
      .updateMany({
        where: { id: streamId, userId, status: "RUNNING" },
        data: { heartbeatAt: new Date() },
      })
      .then(async (updated) => {
        if (updated.count === 0) {
          abortLocalStream(streamId, "Stream no longer running");
          return;
        }
        const row = await prisma.answerStream.findUnique({
          where: { id: streamId },
          select: { cancelRequested: true },
        });
        if (row?.cancelRequested) abortLocalStream(streamId);
      })
      .catch(() => undefined);
  }, STREAM_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  const emit: StreamEmitter = (event, data) => {
    if (closed || settled) return;
    if (event === "token") {
      const text = (data as { text?: unknown }).text;
      if (typeof text === "string") {
        content += text;
        dirty = true;
        scheduleFlush();
      }
      writeLive(event, data);
      return;
    }
    if (event === "status") {
      stages.push(data);
      dirty = true;
      scheduleFlush();
      writeLive(event, data);
      return;
    }
    writeLive(event, data);
  };

  const wasCancelled = async (): Promise<boolean> => {
    if (controller.signal.aborted) return true;
    try {
      const row = await prisma.answerStream.findUnique({
        where: { id: streamId },
        select: { cancelRequested: true },
      });
      return row?.cancelRequested ?? false;
    } catch {
      return controller.signal.aborted;
    }
  };

  const wasInterrupted = async (): Promise<boolean> => {
    const row = await prisma.answerStream
      .findUnique({ where: { id: streamId }, select: { errorCode: true } })
      .catch(() => null);
    return row?.errorCode === "INTERRUPTED";
  };

  const markStopped = async (): Promise<void> => {
    if (settled) return;
    settled = true;
    await flushNow().catch(() => undefined);
    seq += 1;
    const stopped = await prisma.answerStream
      .updateMany({
        where: { id: streamId, userId, status: "RUNNING" },
        data: {
          status: "STOPPED",
          ...NO_ANSWER_TEXT,
          seq,
          heartbeatAt: new Date(),
          expiresAt: expiresAtFromNow(),
        },
      })
      .catch(() => null);
    if (stopped?.count === 0 && (await wasInterrupted())) {
      // Ended by a shutdown, not by the user: without this the answer would vanish unexplained.
      writeLive("error", { code: "INTERRUPTED", message: STREAM_INTERRUPTED_MESSAGE });
    } else {
      writeLive("stopped", { streamId });
    }
    await publishStreamTick(streamId);
  };

  const complete: AnswerStreamSession["complete"] = async (save) => {
    if (settled) return false;
    if (await wasCancelled()) {
      await markStopped();
      return false;
    }
    if (flushing) await flushing;
    const finalPayload = await prisma.$transaction(async (tx) => {
      const state = await tx.answerStream.findUnique({
        where: { id: streamId },
        select: { status: true, cancelRequested: true },
      });
      if (!state || state.status !== "RUNNING" || state.cancelRequested) {
        return null;
      }
      const saved = await save(tx);
      seq += 1;
      await tx.answerStream.update({
        where: { id: streamId },
        data: {
          status: "COMPLETED",
          assistantMessageId: saved.messageId,
          content,
          stages: stages as Prisma.InputJsonValue,
          seq,
          finalPayload: saved as Prisma.InputJsonValue,
          heartbeatAt: new Date(),
          expiresAt: expiresAtFromNow(),
        },
      });
      return saved;
    });
    if (!finalPayload) {
      await markStopped();
      return false;
    }
    settled = true;
    writeLive("final", finalPayload);
    await publishStreamTick(streamId);
    return true;
  };

  const fail: AnswerStreamSession["fail"] = async (code, message, saveError) => {
    if (settled) return;
    if (flushing) await flushing;
    settled = true;
    seq += 1;
    try {
      await prisma.$transaction(async (tx) => {
        const saved = saveError ? await saveError(tx) : null;
        await tx.answerStream.updateMany({
          where: { id: streamId, userId, status: "RUNNING" },
          data: {
            status: "FAILED",
            assistantMessageId: saved?.messageId ?? null,
            ...NO_ANSWER_TEXT,
            seq,
            errorCode: code,
            errorMessage: message,
            heartbeatAt: new Date(),
            expiresAt: expiresAtFromNow(),
          },
        });
      });
    } catch {
      // Conversation or user may have been deleted mid-stream.
    }
    writeLive("error", { code, message });
    await publishStreamTick(streamId);
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    clearInterval(heartbeatTimer);
    activeControllers.delete(streamId);
    if (unsubscribeCancel) {
      unsubscribeCancel();
      unsubscribeCancel = null;
    }
    writer = null;
  };

  return {
    streamId,
    userMessageId: userMessage.id,
    signal: controller.signal,
    emit,
    attachWriter(next) {
      writer = next;
    },
    wasCancelled,
    flushNow,
    complete,
    fail,
    markStopped,
    close,
  };
}

export async function markStreamInterruptedIfStale(streamId: string): Promise<boolean> {
  const cutoff = new Date(Date.now() - STREAM_STALE_MS);
  const res = await prisma.answerStream.updateMany({
    where: { id: streamId, status: "RUNNING", heartbeatAt: { lt: cutoff } },
    data: {
      status: "FAILED",
      ...NO_ANSWER_TEXT,
      errorCode: "INTERRUPTED",
      errorMessage: STREAM_INTERRUPTED_MESSAGE,
      expiresAt: expiresAtFromNow(),
    },
  });
  return res.count > 0;
}

export interface ActiveStreamDto {
  streamId: string;
  userMessageId: string;
  status: "RUNNING";
  seq: number;
  stageCount: number;
  startedAt: Date;
}

export async function getActiveStream(
  userId: string,
  conversationId: string,
): Promise<ActiveStreamDto | null> {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true },
  });
  if (!conv) {
    throw new AppError(404, "NOT_FOUND", "Conversation not found.");
  }

  const row = await prisma.answerStream.findFirst({
    where: { userId, conversationId, status: "RUNNING" },
    orderBy: { createdAt: "desc" },
    select: { id: true, userMessageId: true, seq: true, stages: true, createdAt: true, heartbeatAt: true },
  });
  if (!row) return null;

  if (Date.now() - row.heartbeatAt.getTime() > STREAM_STALE_MS) {
    await markStreamInterruptedIfStale(row.id);
    return null;
  }

  return {
    streamId: row.id,
    userMessageId: row.userMessageId,
    status: "RUNNING",
    seq: row.seq,
    stageCount: Array.isArray(row.stages) ? row.stages.length : 0,
    startedAt: row.createdAt,
  };
}

export async function ensureOwnedStream(
  userId: string,
  conversationId: string,
  streamId: string,
): Promise<void> {
  const row = await prisma.answerStream.findFirst({
    where: { id: streamId, conversationId, userId },
    select: { id: true },
  });
  if (!row) {
    throw new AppError(404, "NOT_FOUND", "Stream not found.");
  }
}

export async function requestStopStream(
  userId: string,
  conversationId: string,
  streamId: string,
): Promise<void> {
  const existing = await prisma.answerStream.findFirst({
    where: { id: streamId, conversationId, userId },
    select: { id: true, status: true },
  });
  if (!existing) {
    throw new AppError(404, "NOT_FOUND", "Stream not found.");
  }
  if (existing.status !== "RUNNING") {
    return;
  }
  await prisma.answerStream.updateMany({
    where: { id: streamId, conversationId, userId, status: "RUNNING" },
    data: { cancelRequested: true },
  });
  abortLocalStream(streamId);
  await publishStreamCancel(streamId);
}

/** Deletes expired terminal streams and abandoned running rows. Never logs content. */
export async function sweepExpiredAnswerStreams(): Promise<void> {
  const now = new Date();
  const staleRunning = new Date(now.getTime() - env.STREAM_TTL_MINUTES * 60_000);
  const res = await prisma.answerStream.deleteMany({
    where: {
      OR: [
        { status: { in: ["COMPLETED", "STOPPED", "FAILED"] }, expiresAt: { lte: now } },
        { status: "RUNNING", heartbeatAt: { lte: staleRunning } },
      ],
    },
  });
  if (res.count > 0) {
    logger.info({ count: res.count }, "Cleaned up expired answer streams");
  }
}
