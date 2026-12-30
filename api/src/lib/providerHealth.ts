import type { Redis } from "ioredis";
import { env } from "../env.js";
import { logger } from "./logger.js";
import { getErrorStatus, isTerminalQuotaError } from "./retryPolicy.js";
import { valkey, valkeyKey } from "./valkey.js";

export type Provider = "gemini" | "openai";
/**
 * Embeddings and text (answers, vision) are different models behind one key. A broken embedding model
 * must not push every answer onto the other provider, so each kind has its own mark.
 */
export type CallKind = "text" | "embed";

export const LONG_DOWN_MS = 10 * 60_000;
const TRANSIENT_DOWN_MS = 60_000;

const PROVIDERS: readonly Provider[] = ["gemini", "openai"];
const KINDS: readonly CallKind[] = ["text", "embed"];
const SYNC_INTERVAL_MS = 5_000;
/** Keyed by healthKey(provider, kind). */
const downUntil = new Map<string, number>();
let syncTimer: ReturnType<typeof setInterval> | null = null;

function healthKey(provider: Provider, kind: CallKind): string {
  return kind === "text" ? valkeyKey("health", provider) : valkeyKey("health", provider, kind);
}

export function markDown(provider: Provider, ms: number, kinds: readonly CallKind[] = KINDS): void {
  for (const kind of kinds) {
    const key = healthKey(provider, kind);
    downUntil.set(key, Date.now() + ms);
    if (ms > 0) {
      void valkey.set(key, "1", "PX", Math.ceil(ms)).catch(() => undefined);
    }
  }
}

export async function syncProviderHealthOnce(client: Redis = valkey): Promise<void> {
  await Promise.all(
    PROVIDERS.flatMap((provider) => KINDS.map((kind) => healthKey(provider, kind))).map(async (key) => {
      try {
        // Use PTTL (remaining duration) rather than timestamps so clock skew across hosts cannot matter.
        const remainingMs = await client.pttl(key);
        if (remainingMs > 0) {
          const sharedUntil = Date.now() + remainingMs;
          const localUntil = downUntil.get(key) ?? 0;
          if (sharedUntil > localUntil) {
            downUntil.set(key, sharedUntil);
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

export function isDown(provider: Provider, kind: CallKind = "text"): boolean {
  const key = healthKey(provider, kind);
  const until = downUntil.get(key);
  if (until === undefined) {
    return false;
  }
  if (Date.now() >= until) {
    downUntil.delete(key);
    return false;
  }
  return true;
}

export function markDownForError(provider: Provider, err: unknown, kind: CallKind = "text"): void {
  const status = getErrorStatus(err);
  // A 400 is about one model or one request (e.g. NIM "DEGRADED function"), not the whole provider:
  // fall back for this call, but keep the provider's other models (embeddings, vision) in use.
  if (status === 400) {
    return;
  }
  // A refused key is about the whole provider; quotas, timeouts and 5xx are about the model called.
  const keyRefused = status === 401 || status === 403;
  const downMs = keyRefused || isTerminalQuotaError(err) ? LONG_DOWN_MS : TRANSIENT_DOWN_MS;
  markDown(provider, downMs, keyRefused ? KINDS : [kind]);
  logger.warn({ provider, kind: keyRefused ? "all" : kind, status, downMs }, "Provider marked down");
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
