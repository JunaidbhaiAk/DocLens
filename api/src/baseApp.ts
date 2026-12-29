import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { AppError, asyncHandler, errorHandler } from "./lib/errors.js";
import { httpLogger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { originCheck } from "./middleware/originCheck.js";

/** Shared security, parsing, logging, CSRF, and health setup for API and chat servers. */
export function createBaseApp(): express.Express {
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

  return app;
}

export function finishApp(app: express.Express): express.Express {
  app.use((_req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", "Route not found."));
  });
  app.use(errorHandler);
  return app;
}
