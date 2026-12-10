import type { NextFunction, Request, Response } from "express";
import { MulterError } from "multer";
import { ZodError } from "zod";
import { logger } from "./logger.js";

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isJsonSyntaxError(err: unknown): err is SyntaxError & { status?: number } {
  return err instanceof SyntaxError && "status" in err && err.status === 400;
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: { code: err.code, message: err.message },
    });
    return;
  }

  if (err instanceof MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: { code: "FILE_TOO_LARGE", message: "File exceeds the maximum allowed size." },
      });
      return;
    }
    res.status(400).json({
      error: { code: "UPLOAD_ERROR", message: err.message },
    });
    return;
  }

  if (err instanceof ZodError) {
    const firstIssue = err.issues[0];
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: firstIssue?.message ?? "Invalid request input.",
      },
    });
    return;
  }

  if (isJsonSyntaxError(err)) {
    res.status(400).json({
      error: { code: "INVALID_JSON", message: "Malformed JSON request body." },
    });
    return;
  }

  const requestId = "id" in req ? String(req.id) : undefined;
  const errName = err instanceof Error ? err.name : "UnknownError";
  const errMessage = err instanceof Error ? err.message : "Unknown error";

  logger.error({ errName, errMessage, requestId }, "Unhandled request error");

  res.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "Something went wrong." },
  });
}
