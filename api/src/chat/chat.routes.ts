import { Router } from "express";
import { env } from "../env.js";
import { asyncHandler } from "../lib/errors.js";
import { askRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import { prepareAnswerStream } from "./answerPipeline.js";
import {
  conversationIdParamsSchema,
  createConversationSchema,
  parseAskQuestionBody,
  streamIdParamsSchema,
  streamResumeQuerySchema,
  updateConversationSchema,
} from "./chat.schemas.js";
import * as chatService from "./chat.service.js";
import type { StreamEventName } from "./streamConstants.js";
import { ensureOwnedStream, getActiveStream, requestStopStream } from "./streamQueries.js";
import { followAnswerStream } from "./streamReader.js";
import { trackStreamPromise } from "./streamRegistry.js";

function initSse(res: import("express").Response, extraHeaders?: Record<string, string>): void {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  res.flushHeaders();
}

function startHeartbeat(res: import("express").Response, isStopped: () => boolean): ReturnType<typeof setInterval> {
  // A slow first token used to leave the stream silent; the Next rewrite proxy cut it after ~30 s
  // and the browser then waited forever. An SSE comment line keeps it alive; clients ignore it.
  const timer = setInterval(() => {
    if (!res.writableEnded && !isStopped()) {
      res.write(": keep-alive\n\n");
    }
  }, env.SSE_HEARTBEAT_MS);
  timer.unref?.();
  return timer;
}

export const chatRouter = Router();

chatRouter.use(requireAuth);

chatRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const conversations = await chatService.listConversations(userId);
    res.status(200).json({ conversations });
  }),
);

chatRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { scopeDocumentIds, folderId } = createConversationSchema.parse(req.body ?? {});
    const conversation = await chatService.createConversation(userId, scopeDocumentIds, folderId);
    res.status(201).json(conversation);
  }),
);

chatRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    const input = updateConversationSchema.parse(req.body);
    const conversation = await chatService.updateConversation(userId, id, input);
    res.status(200).json(conversation);
  }),
);

chatRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    await chatService.deleteConversation(userId, id);
    res.status(204).send();
  }),
);

chatRouter.get(
  "/:id/messages",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    const messages = await chatService.listMessages(userId, id);
    res.status(200).json({ messages });
  }),
);

chatRouter.get(
  "/:id/streams/active",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    const stream = await getActiveStream(userId, id);
    res.status(200).json({ stream });
  }),
);

chatRouter.get(
  "/:id/streams/:streamId",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, streamId } = streamIdParamsSchema.parse(req.params);
    const { from, stageFrom } = streamResumeQuerySchema.parse(req.query);
    await ensureOwnedStream(userId, id, streamId);

    initSse(res, { "X-Stream-Id": streamId });
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    };
    res.on("close", onClose);
    const emit = (event: StreamEventName, data: unknown) => {
      if (res.writableEnded || abortController.signal.aborted) {
        return;
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = startHeartbeat(res, () => abortController.signal.aborted);

    try {
      await followAnswerStream({
        userId,
        conversationId: id,
        streamId,
        from,
        stageFrom,
        emit,
        signal: abortController.signal,
      });
    } finally {
      clearInterval(heartbeat);
      res.off("close", onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }),
);

chatRouter.post(
  "/:id/streams/:streamId/stop",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, streamId } = streamIdParamsSchema.parse(req.params);
    await requestStopStream(userId, id, streamId);
    res.status(202).json({ ok: true });
  }),
);

chatRouter.post(
  "/:id/messages",
  askRateLimit,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    const { question, reaskMessageId, findAll } = parseAskQuestionBody(req.body);

    const prepared = await prepareAnswerStream({
      userId,
      conversationId: id,
      question,
      findAll,
      ...(reaskMessageId ? { reaskMessageId } : {}),
    });

    if (prepared.kind === "busy") {
      initSse(res);
      res.write(
        `event: error\ndata: ${JSON.stringify({ code: "FIND_ALL_BUSY", message: prepared.message })}\n\n`,
      );
      res.end();
      return;
    }

    const { session, run } = prepared;
    initSse(res, { "X-Stream-Id": session.streamId });

    let detached = false;
    const heartbeat = startHeartbeat(res, () => detached);
    const emit = (event: StreamEventName, data: unknown) => {
      if (detached || res.writableEnded) {
        return;
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Disconnect detaches only the socket writer; generation keeps running to completion (TECH-10).
    const onClose = () => {
      if (!res.writableFinished) {
        detached = true;
        session.attachWriter(null);
        clearInterval(heartbeat);
      }
    };
    res.on("close", onClose);

    emit("stream", { streamId: session.streamId, seq: 0 });
    session.attachWriter(emit);

    const runner = run();
    trackStreamPromise(runner);
    try {
      await runner;
    } finally {
      clearInterval(heartbeat);
      res.off("close", onClose);
      session.attachWriter(null);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }),
);
