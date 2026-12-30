import type { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  STREAM_HEARTBEAT_INTERVAL_MS,
  type StreamEmitter,
  type StreamEventName,
} from "./streamConstants.js";
import { abortLocalStream } from "./streamRegistry.js";
import { publishStreamTick } from "./streamSignals.js";

/** Mutable state of one locally generating stream, shared by buffering and settling. */
export interface StreamState {
  readonly streamId: string;
  readonly userId: string;
  writer: StreamEmitter | null;
  closed: boolean;
  settled: boolean;
  content: string;
  readonly stages: unknown[];
  seq: number;
  dirty: boolean;
  flushing: Promise<void> | null;
  flushTimer: ReturnType<typeof setTimeout> | null;
}

export function createStreamState(streamId: string, userId: string): StreamState {
  return {
    streamId,
    userId,
    writer: null,
    closed: false,
    settled: false,
    content: "",
    stages: [],
    seq: 0,
    dirty: false,
    flushing: null,
    flushTimer: null,
  };
}

export function writeLive(state: StreamState, event: StreamEventName, data: unknown): void {
  if (!state.writer || state.closed) return;
  state.writer(event, data);
}

async function runFlush(state: StreamState): Promise<void> {
  const { streamId, userId } = state;
  if (state.closed || state.settled || !state.dirty) return;
  state.dirty = false;
  state.seq += 1;
  const snapContent = state.content;
  const snapStages = [...state.stages];
  const snapSeq = state.seq;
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
    state.dirty = true;
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ streamId, errName }, "Failed to flush answer stream");
  }
}

export function clearFlushTimer(state: StreamState): void {
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = null;
  }
}

export async function flushNow(state: StreamState): Promise<void> {
  clearFlushTimer(state);
  if (state.flushing) {
    await state.flushing;
  }
  if (state.dirty && !state.settled && !state.closed) {
    state.flushing = runFlush(state).finally(() => {
      state.flushing = null;
    });
    await state.flushing;
  }
}

export function scheduleFlush(state: StreamState): void {
  if (state.flushTimer || state.closed || state.settled) return;
  state.flushTimer = setTimeout(() => {
    state.flushTimer = null;
    void flushNow(state);
  }, env.STREAM_FLUSH_MS);
  state.flushTimer.unref?.();
}

export function startStreamHeartbeat(state: StreamState): ReturnType<typeof setInterval> {
  const { streamId, userId } = state;
  const heartbeatTimer = setInterval(() => {
    if (state.closed || state.settled) return;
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
  return heartbeatTimer;
}
