import { Router } from "express";
import { env } from "../env.js";
import { asyncHandler } from "../lib/errors.js";
import { askRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import {
  conversationIdParamsSchema,
  createConversationSchema,
  parseAskQuestionBody,
  updateConversationSchema,
} from "./chat.schemas.js";
import * as chatService from "./chat.service.js";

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

chatRouter.post(
  "/:id/messages",
  askRateLimit,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = conversationIdParamsSchema.parse(req.params);
    const { question, reaskMessageId, findAll } = parseAskQuestionBody(req.body);

    // Verify ownership before switching response into SSE mode.
    await chatService.getOwnedConversation(userId, id);

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    };
    res.on("close", onClose);

    const emit = (event: "token" | "status" | "final" | "error", data: unknown) => {
      if (res.writableEnded || abortController.signal.aborted) {
        return;
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // A slow first token used to leave the stream silent; the Next rewrite proxy cut it after ~30 s
    // and the browser then waited forever. An SSE comment line keeps it alive; clients ignore it.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.write(": keep-alive\n\n");
      }
    }, env.SSE_HEARTBEAT_MS);

    try {
      await chatService.answerQuestionStream(
        userId,
        id,
        question,
        emit,
        abortController.signal,
        reaskMessageId,
        findAll,
      );
    } finally {
      clearInterval(heartbeat);
      res.off("close", onClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }),
);
