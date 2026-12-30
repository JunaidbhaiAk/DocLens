import { prisma } from "../lib/prisma.js";
import {
  clearFlushTimer,
  createStreamState,
  flushNow,
  scheduleFlush,
  startStreamHeartbeat,
  writeLive,
  type StreamState,
} from "./streamBuffer.js";
import { expiresAtFromNow, type StreamEmitter } from "./streamConstants.js";
import { abortLocalStream, registerLocalStream, unregisterLocalStream } from "./streamRegistry.js";
import {
  completeStream,
  failStream,
  markStopped,
  wasCancelled,
  type SaveAnswer,
  type SaveErrorReply,
} from "./streamSettle.js";
import { streamCancelChannel, subscribeStreamChannel } from "./streamSignals.js";

export interface AnswerStreamSession {
  readonly streamId: string;
  readonly userMessageId: string;
  readonly signal: AbortSignal;
  readonly emit: StreamEmitter;
  attachWriter(writer: StreamEmitter | null): void;
  wasCancelled(): Promise<boolean>;
  flushNow(): Promise<void>;
  complete(save: SaveAnswer): Promise<boolean>;
  fail(code: string, message: string, saveError?: SaveErrorReply): Promise<void>;
  markStopped(): Promise<void>;
  close(): Promise<void>;
}

interface NewStreamParams {
  userId: string;
  conversationId: string;
  conversationTitle: string | null;
  question: string;
}

async function createStreamRows(params: NewStreamParams) {
  const { userId, conversationId, conversationTitle, question } = params;
  const now = new Date();
  const initialExpiry = expiresAtFromNow();

  return prisma.$transaction(async (tx) => {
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
}

/** Buffers tokens and status stages for the flusher, and mirrors every event to the live writer. */
function createEmitter(state: StreamState): StreamEmitter {
  return (event, data) => {
    if (state.closed || state.settled) return;
    if (event === "token") {
      const text = (data as { text?: unknown }).text;
      if (typeof text === "string") {
        state.content += text;
        state.dirty = true;
        scheduleFlush(state);
      }
      writeLive(state, event, data);
      return;
    }
    if (event === "status") {
      state.stages.push(data);
      state.dirty = true;
      scheduleFlush(state);
      writeLive(state, event, data);
      return;
    }
    writeLive(state, event, data);
  };
}

/** Starts the cancel subscription and heartbeat; returns the close that releases both. */
function startStreamResources(state: StreamState): () => Promise<void> {
  const { streamId } = state;
  let unsubscribeCancel: (() => void) | null = null;

  void subscribeStreamChannel(streamCancelChannel(streamId), () => {
    abortLocalStream(streamId);
  }).then((unsub) => {
    if (state.closed) {
      unsub();
    } else {
      unsubscribeCancel = unsub;
    }
  });

  const heartbeatTimer = startStreamHeartbeat(state);

  return async () => {
    if (state.closed) return;
    state.closed = true;
    clearFlushTimer(state);
    clearInterval(heartbeatTimer);
    unregisterLocalStream(streamId);
    if (unsubscribeCancel) {
      unsubscribeCancel();
      unsubscribeCancel = null;
    }
    state.writer = null;
  };
}

/**
 * Creates the user Message, updates Conversation metadata, and creates the AnswerStream row in one
 * transaction. Generation uses the returned AbortSignal (detached from the HTTP socket).
 */
export async function createAnswerStreamSession(
  params: NewStreamParams,
): Promise<AnswerStreamSession> {
  const { userMessage, stream } = await createStreamRows(params);

  const streamId = stream.id;
  const controller = new AbortController();
  registerLocalStream(streamId, controller);

  const state = createStreamState(streamId, params.userId);
  const close = startStreamResources(state);

  return {
    streamId,
    userMessageId: userMessage.id,
    signal: controller.signal,
    emit: createEmitter(state),
    attachWriter(next) {
      state.writer = next;
    },
    wasCancelled: () => wasCancelled(state, controller.signal),
    flushNow: () => flushNow(state),
    complete: (save) => completeStream(state, controller.signal, save),
    fail: (code, message, saveError) => failStream(state, code, message, saveError),
    markStopped: () => markStopped(state),
    close,
  };
}
