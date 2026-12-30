import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { flushNow, writeLive, type StreamState } from "./streamBuffer.js";
import { expiresAtFromNow, NO_ANSWER_TEXT, STREAM_INTERRUPTED_MESSAGE } from "./streamConstants.js";
import { publishStreamTick } from "./streamSignals.js";

export type SaveAnswer = (
  tx: Prisma.TransactionClient,
) => Promise<Record<string, unknown> & { messageId: string }>;

export type SaveErrorReply = (tx: Prisma.TransactionClient) => Promise<{ messageId: string }>;

export async function wasCancelled(state: StreamState, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return true;
  try {
    const row = await prisma.answerStream.findUnique({
      where: { id: state.streamId },
      select: { cancelRequested: true },
    });
    return row?.cancelRequested ?? false;
  } catch {
    return signal.aborted;
  }
}

async function wasInterrupted(streamId: string): Promise<boolean> {
  const row = await prisma.answerStream
    .findUnique({ where: { id: streamId }, select: { errorCode: true } })
    .catch(() => null);
  return row?.errorCode === "INTERRUPTED";
}

export async function markStopped(state: StreamState): Promise<void> {
  const { streamId, userId } = state;
  if (state.settled) return;
  state.settled = true;
  await flushNow(state).catch(() => undefined);
  state.seq += 1;
  const stopped = await prisma.answerStream
    .updateMany({
      where: { id: streamId, userId, status: "RUNNING" },
      data: {
        status: "STOPPED",
        ...NO_ANSWER_TEXT,
        seq: state.seq,
        heartbeatAt: new Date(),
        expiresAt: expiresAtFromNow(),
      },
    })
    .catch(() => null);
  if (stopped?.count === 0 && (await wasInterrupted(streamId))) {
    // Ended by a shutdown, not by the user: without this the answer would vanish unexplained.
    writeLive(state, "error", { code: "INTERRUPTED", message: STREAM_INTERRUPTED_MESSAGE });
  } else {
    writeLive(state, "stopped", { streamId });
  }
  await publishStreamTick(streamId);
}

/** Saves the answer and completes the stream row together, unless it was stopped or cancelled. */
function commitAnswer(state: StreamState, save: SaveAnswer) {
  const { streamId } = state;
  return prisma.$transaction(async (tx) => {
    const current = await tx.answerStream.findUnique({
      where: { id: streamId },
      select: { status: true, cancelRequested: true },
    });
    if (!current || current.status !== "RUNNING" || current.cancelRequested) {
      return null;
    }
    const saved = await save(tx);
    state.seq += 1;
    await tx.answerStream.update({
      where: { id: streamId },
      data: {
        status: "COMPLETED",
        assistantMessageId: saved.messageId,
        content: state.content,
        stages: state.stages as Prisma.InputJsonValue,
        seq: state.seq,
        finalPayload: saved as Prisma.InputJsonValue,
        heartbeatAt: new Date(),
        expiresAt: expiresAtFromNow(),
      },
    });
    return saved;
  });
}

export async function completeStream(
  state: StreamState,
  signal: AbortSignal,
  save: SaveAnswer,
): Promise<boolean> {
  if (state.settled) return false;
  if (await wasCancelled(state, signal)) {
    await markStopped(state);
    return false;
  }
  if (state.flushing) await state.flushing;
  const finalPayload = await commitAnswer(state, save);
  if (!finalPayload) {
    await markStopped(state);
    return false;
  }
  state.settled = true;
  writeLive(state, "final", finalPayload);
  await publishStreamTick(state.streamId);
  return true;
}

export async function failStream(
  state: StreamState,
  code: string,
  message: string,
  saveError?: SaveErrorReply,
): Promise<void> {
  const { streamId, userId } = state;
  if (state.settled) return;
  if (state.flushing) await state.flushing;
  state.settled = true;
  state.seq += 1;
  try {
    await prisma.$transaction(async (tx) => {
      const saved = saveError ? await saveError(tx) : null;
      await tx.answerStream.updateMany({
        where: { id: streamId, userId, status: "RUNNING" },
        data: {
          status: "FAILED",
          assistantMessageId: saved?.messageId ?? null,
          ...NO_ANSWER_TEXT,
          seq: state.seq,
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
  writeLive(state, "error", { code, message });
  await publishStreamTick(streamId);
}
