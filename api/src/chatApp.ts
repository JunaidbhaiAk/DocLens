import type express from "express";
import { createBaseApp, finishApp } from "./baseApp.js";
import { chatRouter } from "./chat/chat.routes.js";

/** Standalone chat Express app: serves /api/health and /api/conversations only (TECH-10 PR 2). */
export function createChatApp(): express.Express {
  const app = createBaseApp();
  app.use("/api/conversations", chatRouter);
  return finishApp(app);
}

export const chatApp = createChatApp();
