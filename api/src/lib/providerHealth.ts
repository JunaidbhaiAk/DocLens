import type { Redis } from "ioredis";
import { env } from "../env.js";
import { logger } from "./logger.js";
import { getErrorStatus, isTerminalQuotaError } from "./retryPolicy.js";
import { valkey, valkeyKey } from "./valkey.js";

export type Provider = "gemini" | "openai";

export const LONG_DOWN_MS = 10 * 60_000;
const TRANSIENT_DOWN_MS = 60_000;

const PROVIDERS: readonly Provider[] = ["gemini", "openai"];
const SYNC_INTERVAL_MS = 5_000;
const downUntil = new Map<Provider, number>();
let syncTimer: ReturnType<typeof setInterval> | null = null;

function healthKey(provider: Provider): string {
  return valkeyKey("health", provider);
}

export function markDown(provider: Provider, ms: number): void {
  downUntil.set(provider, Date.now() + ms);
  if (ms > 0) {
    void valkey.set(healthKey(provider), "1", "PX", Math.ceil(ms)).catch(() => undefined);
  }
}

export async function syncProviderHealthOnce(client: Redis = valkey): Promise<void> {
  await Promise.all(
    PROVIDERS.map(async (provider) => {
      try {
        // Use PTTL (remaining duration) rather than timestamps so clock skew across hosts cannot matter.
        const remainingMs = await client.pttl(healthKey(provider));
        if (remainingMs > 0) {
          const sharedUntil = Date.now() + remainingMs;
          const localUntil = downUntil.get(provider) ?? 0;
          if (sharedUntil > localUntil) {
            downUntil.set(provider, sharedUntil);
          }
        }
      } catch {
        // Valkey is unavailable; keep local memory until the next sync tick.
      }
    }),
  );
}

export function startProviderHealthSync(): void {
  if (syncTimer) {
    return;
  }
  void syncProviderHealthOnce();
  syncTimer = setInterval(() => {
    void syncProviderHealthOnce();
  }, SYNC_INTERVAL_MS);
  syncTimer.unref();
}

export function stopProviderHealthSync(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

export function isDown(provider: Provider): boolean {
  const until = downUntil.get(provider);
  if (until === undefined) {
    return false;
  }
  if (Date.now() >= until) {
    downUntil.delete(provider);
    return false;
  }
  return true;
}

export function markDownForError(provider: Provider, err: unknown): void {
  const status = getErrorStatus(err);
  // A 400 is about one model or one request (e.g. NIM "DEGRADED function"), not the whole provider:
  // fall back for this call, but keep the provider's other models (embeddings, vision) in use.
  if (status === 400) {
    return;
  }
  const longOutage = status === 401 || status === 403 || isTerminalQuotaError(err);
  const downMs = longOutage ? LONG_DOWN_MS : TRANSIENT_DOWN_MS;
  markDown(provider, downMs);
  logger.warn({ provider, status, downMs }, "Provider marked down");
}

export function resetProviderHealth(): void {
  downUntil.clear();
}

export function isProviderConfigured(provider: Provider): boolean {
  return provider === "gemini" ? Boolean(env.GEMINI_API_KEY) : Boolean(env.OPENAI_API_KEY);
}

export function otherProvider(provider: Provider): Provider {
  return provider === "gemini" ? "openai" : "gemini";
}

/** One line per switch. Never put prompt text, document text or keys in here. */
export function logProviderFallback(
  op: string,
  from: Provider,
  to: Provider | "keyword-only",
  err: unknown,
): void {
  logger.warn(
    {
      op,
      from,
      to,
      errName: err instanceof Error ? err.name : "UnknownError",
      status: getErrorStatus(err),
    },
    "LLM provider fallback",
  );
}
