import { env } from "../env.js";
import { logger } from "./logger.js";
import { getErrorStatus, isTerminalQuotaError } from "./retryPolicy.js";

export type Provider = "gemini" | "openai";

export const LONG_DOWN_MS = 10 * 60_000;
const TRANSIENT_DOWN_MS = 60_000;

// ponytail: per-process memory only. A restart forgets it and each API instance learns on its own;
// a shared breaker would need Redis or a DB row, which one container does not justify.
const downUntil = new Map<Provider, number>();

export function markDown(provider: Provider, ms: number): void {
  downUntil.set(provider, Date.now() + ms);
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
