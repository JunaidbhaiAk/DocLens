import type { CookieOptions, Response } from "express";
import { Router } from "express";
import { env } from "../env.js";
import { AppError, asyncHandler } from "../lib/errors.js";
import { authRateLimit } from "../middleware/rateLimits.js";
import {
  getAuthUserId,
  requireAuth,
  SESSION_COOKIE_NAME,
} from "../middleware/requireAuth.js";
import { deleteAccountSchema, loginSchema, signupSchema } from "./auth.schemas.js";
import * as authService from "./auth.service.js";

const BASE_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: env.COOKIE_SECURE,
  path: "/",
};

function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    ...BASE_COOKIE_OPTIONS,
    expires: expiresAt,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
}

export const authRouter = Router();

authRouter.post(
  "/signup",
  authRateLimit,
  asyncHandler(async (req, res) => {
    const { email, password } = signupSchema.parse(req.body);
    const result = await authService.signup(email, password);
    setSessionCookie(res, result.token, result.expiresAt);
    res.status(201).json(result.user);
  }),
);

authRouter.post(
  "/login",
  authRateLimit,
  asyncHandler(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const result = await authService.login(email, password);
    setSessionCookie(res, result.token, result.expiresAt);
    res.status(200).json(result.user);
  }),
);

authRouter.post(
  "/logout",
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    if (!req.sessionTokenHash) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
    }
    await authService.logout(userId, req.sessionTokenHash);
    clearSessionCookie(res);
    res.status(204).send();
  }),
);

authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const user = await authService.getMe(userId);
    res.status(200).json(user);
  }),
);

authRouter.delete(
  "/account",
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { password } = deleteAccountSchema.parse(req.body);
    await authService.deleteAccount(userId, password);
    clearSessionCookie(res);
    res.status(204).send();
  }),
);
