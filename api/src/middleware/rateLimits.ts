import rateLimit, { ipKeyGenerator, type RateLimitRequestHandler } from "express-rate-limit";
import type { Redis } from "ioredis";
import { env } from "../env.js";
import { valkey, valkeyKey } from "../lib/valkey.js";
import { FallbackRateLimitStore } from "./rateLimitStore.js";

/** Limits are skipped in tests by default; rate-limit tests switch them on here. */
export const RATE_LIMIT_CONFIG = {
  skipInTests: true,
};

function shouldSkip(): boolean {
  return env.NODE_ENV === "test" && RATE_LIMIT_CONFIG.skipInTests;
}

export interface RateLimiters {
  authRateLimit: RateLimitRequestHandler;
  uploadRateLimit: RateLimitRequestHandler;
  askRateLimit: RateLimitRequestHandler;
  scanRateLimit: RateLimitRequestHandler;
}

function buildLimiter(params: {
  client: Redis;
  prefixNamespace: string;
  name: string;
  limit: number;
  message: string;
  byUser: boolean;
}): RateLimitRequestHandler {
  const { client, prefixNamespace, name, limit, message, byUser } = params;
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    store: new FallbackRateLimitStore(client, `${valkeyKey(prefixNamespace, name)}:`),
    ...(byUser ? { keyGenerator: (req) => req.userId ?? ipKeyGenerator(req.ip ?? "") } : {}),
    skip: shouldSkip,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: "RATE_LIMITED",
          message,
        },
      });
    },
  });
}

export function createRateLimiters(
  client: Redis = valkey,
  prefixNamespace = "rl",
): RateLimiters {
  return {
    authRateLimit: buildLimiter({
      client,
      prefixNamespace,
      name: "auth",
      limit: 10,
      message: "Too many authentication attempts. Please try again in a minute.",
      byUser: false,
    }),
    uploadRateLimit: buildLimiter({
      client,
      prefixNamespace,
      name: "upload",
      limit: 20,
      message: "Upload rate limit reached. Please wait a minute and try again.",
      byUser: true,
    }),
    askRateLimit: buildLimiter({
      client,
      prefixNamespace,
      name: "ask",
      limit: 30,
      message: "Question rate limit reached. Please wait a minute and try again.",
      byUser: true,
    }),
    scanRateLimit: buildLimiter({
      client,
      prefixNamespace,
      name: "scan",
      limit: 5,
      message: "Scan limit reached. Please wait a minute and try again.",
      byUser: true,
    }),
  };
}

const defaultLimiters = createRateLimiters(valkey);

export const authRateLimit = defaultLimiters.authRateLimit;
export const uploadRateLimit = defaultLimiters.uploadRateLimit;
export const askRateLimit = defaultLimiters.askRateLimit;
export const scanRateLimit = defaultLimiters.scanRateLimit;
