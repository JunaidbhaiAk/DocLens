import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  expiresAtFromNow,
  NO_ANSWER_TEXT,
  STREAM_INTERRUPTED_MESSAGE,
  STREAM_STALE_MS,
} from "./streamConstants.js";
import { abortLocalStream } from "./streamRegistry.js";
import { publishStreamCancel } from "./streamSignals.js";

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
