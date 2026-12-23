import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { authRouter } from "./auth/auth.routes.js";
import { chatRouter } from "./chat/chat.routes.js";
import { datesRouter } from "./dates/dates.routes.js";
import { documentsRouter } from "./documents/documents.routes.js";
import { foldersRouter, workspaceRouter } from "./folders/folders.routes.js";
import { AppError, asyncHandler, errorHandler } from "./lib/errors.js";
import { httpLogger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { originCheck } from "./middleware/originCheck.js";

export function createApp(): express.Express {
  const app = express();
  // Exactly one trusted hop: the web container proxy appends the visitor address in forwarded-for.cjs.
  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));
  app.use(httpLogger);
  app.use(originCheck);

  app.get(
    "/api/health",
    asyncHandler(async (_req, res) => {
      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch {
        throw new AppError(503, "DB_UNAVAILABLE", "Database is unavailable.");
      }
      res.status(200).json({ ok: true });
    }),
  );

  app.use("/api/auth", authRouter);
  app.use("/api/workspace", workspaceRouter);
  app.use("/api/folders", foldersRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", chatRouter);
  app.use("/api/dates", datesRouter);

  app.use((_req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", "Route not found."));
  });

  app.use(errorHandler);

  return app;
}

export const app = createApp();
