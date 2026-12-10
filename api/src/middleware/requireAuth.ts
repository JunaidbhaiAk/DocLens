import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../env.js";
import { AppError, asyncHandler } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";

export const SESSION_COOKIE_NAME = "sid";

export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export const requireAuth = asyncHandler(
  async (req: Request, res: Response, next: NextFunction) => {
    const rawToken: unknown = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof rawToken !== "string" || rawToken.length === 0) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      select: { userId: true, expiresAt: true },
    });

    if (!session || session.expiresAt <= new Date()) {
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.COOKIE_SECURE,
        path: "/",
      });
      throw new AppError(401, "UNAUTHORIZED", "Session expired or invalid.");
    }

    req.userId = session.userId;
    req.sessionTokenHash = tokenHash;
    next();
  },
);

export function getAuthUserId(req: Request): string {
  if (!req.userId) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
  }
  return req.userId;
}
