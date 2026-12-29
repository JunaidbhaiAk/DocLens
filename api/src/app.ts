import type express from "express";
import { authRouter } from "./auth/auth.routes.js";
import { createBaseApp, finishApp } from "./baseApp.js";
import { chatRouter } from "./chat/chat.routes.js";
import { datesRouter } from "./dates/dates.routes.js";
import { documentsRouter } from "./documents/documents.routes.js";
import { env } from "./env.js";
import { foldersRouter, workspaceRouter } from "./folders/folders.routes.js";

export interface CreateAppOptions {
  chatRoutesEnabled?: boolean;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = createBaseApp();
  const chatRoutesEnabled = options.chatRoutesEnabled ?? env.CHAT_ROUTES_ENABLED;

  app.use("/api/auth", authRouter);
  app.use("/api/workspace", workspaceRouter);
  app.use("/api/folders", foldersRouter);
  app.use("/api/documents", documentsRouter);
  if (chatRoutesEnabled) {
    app.use("/api/conversations", chatRouter);
  }
  app.use("/api/dates", datesRouter);

  return finishApp(app);
}

export const app = createApp();
