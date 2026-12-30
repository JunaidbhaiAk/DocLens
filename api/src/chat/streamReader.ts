import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import {
  STREAM_INTERRUPTED_MESSAGE,
  STREAM_STALE_MS,
  type StreamEmitter,
} from "./streamConstants.js";
import { markStreamInterruptedIfStale } from "./streamQueries.js";
import { streamTickChannel, subscribeStreamChannel } from "./streamSignals.js";

const STREAM_POLL_MS = 500;

interface StreamCursor {
  chars: number;
  stages: number;
}

/**
 * Replays missed stages/text from `from`/`stageFrom` and follows live updates until terminal or
 * client disconnect. Valkey pub/sub wakes the loop early; DB polling guarantees delivery without it.
 */
export async function followAnswerStream(params: {
  userId: string;
  conversationId: string;
  streamId: string;
  from: number;
  stageFrom: number;
  emit: StreamEmitter;
  signal: AbortSignal;
}): Promise<void> {
  const { userId, conversationId, streamId, from, stageFrom, emit, signal } = params;
  const cursor: StreamCursor = { chars: Math.max(0, from), stages: Math.max(0, stageFrom) };

  const initial = await prisma.answerStream.findFirst({
    where: { id: streamId, conversationId, userId },
    select: {
      id: true,
      status: true,
      seq: true,
      stages: true,
      content: true,
      finalPayload: true,
      errorCode: true,
      errorMessage: true,
      heartbeatAt: true,
    },
  });
  if (!initial) {
    throw new AppError(404, "NOT_FOUND", "Stream not found.");
  }

  emit("stream", { streamId, seq: initial.seq });

  const emitDelta = (row: typeof initial): boolean => {
    const stages = Array.isArray(row.stages) ? row.stages : [];
    while (cursor.stages < stages.length) {
      emit("status", stages[cursor.stages]);
      cursor.stages += 1;
    }
    if (row.content.length > cursor.chars) {
      emit("token", { text: row.content.slice(cursor.chars) });
      cursor.chars = row.content.length;
    }

    if (row.status === "COMPLETED") {
      if (row.finalPayload) {
        emit("final", row.finalPayload);
      }
      return true;
    }
    if (row.status === "STOPPED") {
      emit("stopped", { streamId });
      return true;
    }
    if (row.status === "FAILED") {
      emit("error", {
        code: row.errorCode ?? "INTERRUPTED",
        message: row.errorMessage ?? STREAM_INTERRUPTED_MESSAGE,
      });
      return true;
    }
    return false;
  };

  if (emitDelta(initial) || signal.aborted) {
    return;
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    let checking = false;
    let recheck = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let unsubscribe: (() => void) | null = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      signal.removeEventListener("abort", finish);
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      resolve();
    };

    const checkOnce = async () => {
      if (finished || signal.aborted) {
        finish();
        return;
      }
      if (checking) {
        recheck = true;
        return;
      }
      checking = true;
      try {
        const row = await prisma.answerStream.findFirst({
          where: { id: streamId, conversationId, userId },
          select: {
            id: true,
            status: true,
            seq: true,
            stages: true,
            content: true,
            finalPayload: true,
            errorCode: true,
            errorMessage: true,
            heartbeatAt: true,
          },
        });
        if (!row) {
          emit("error", { code: "NOT_FOUND", message: "Stream not found." });
          finish();
          return;
        }
        if (emitDelta(row)) {
          finish();
          return;
        }
        if (row.status === "RUNNING" && Date.now() - row.heartbeatAt.getTime() > STREAM_STALE_MS) {
          await markStreamInterruptedIfStale(streamId);
          emit("error", { code: "INTERRUPTED", message: STREAM_INTERRUPTED_MESSAGE });
          finish();
          return;
        }
      } catch {
        // Transient DB error: keep waiting until the next poll tick.
      } finally {
        checking = false;
        if (recheck && !finished && !signal.aborted) {
          recheck = false;
          void checkOnce();
        }
      }
    };

    signal.addEventListener("abort", finish, { once: true });
    pollTimer = setInterval(() => {
      void checkOnce();
    }, STREAM_POLL_MS);
    pollTimer.unref?.();

    void subscribeStreamChannel(streamTickChannel(streamId), () => {
      void checkOnce();
    }).then((unsub) => {
      if (finished) {
        unsub();
      } else {
        unsubscribe = unsub;
      }
    });
  });
}
