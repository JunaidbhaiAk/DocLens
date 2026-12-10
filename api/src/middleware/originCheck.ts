import type { NextFunction, Request, Response } from "express";
import { env } from "../env.js";
import { AppError } from "../lib/errors.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function extractOrigin(urlValue: string): string | null {
  try {
    return new URL(urlValue).origin;
  } catch {
    return null;
  }
}

export function originCheck(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const origin = req.get("origin");
  if (origin !== undefined) {
    if (origin !== env.WEB_ORIGIN) {
      next(new AppError(403, "INVALID_ORIGIN", "Cross-origin request blocked."));
      return;
    }
    next();
    return;
  }

  const referer = req.get("referer");
  if (referer !== undefined) {
    const refererOrigin = extractOrigin(referer);
    if (refererOrigin !== env.WEB_ORIGIN) {
      next(new AppError(403, "INVALID_ORIGIN", "Cross-origin request blocked."));
      return;
    }
  }

  next();
}
