import { AppError } from "./errors.js";

export const MAX_BACKGROUND_ATTEMPTS = 3;
export const BASE_BACKOFF_DELAY_MS = 30_000;
export const DAILY_DELAY_THRESHOLD_MS = 15 * 60_000;

const PER_DAY_RE = /\b(?:per[\s-]*day|requestsperday|daily\s+limit|GenerateRequestsPerDay)\b/i;

export function extractRetryDelayMs(err: unknown, depth = 0): number | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }

  const retryAfterSeconds = (err as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  if (
    typeof retryAfterSeconds === "number" &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return Math.round(retryAfterSeconds * 1000);
  }

  const message = (err as { message?: unknown }).message;
  const details = (err as { details?: unknown }).details;
  const text = [
    typeof message === "string" ? message : "",
    details !== undefined ? (typeof details === "string" ? details : JSON.stringify(details)) : "",
  ]
    .filter(Boolean)
    .join(" ");

  const secMatch = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
  if (secMatch?.[1]) {
    return Math.round(Number(secMatch[1]) * 1000);
  }

  const retryInMatch = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(text);
  if (retryInMatch) {
    const hours = Number(retryInMatch[1] ?? 0);
    const mins = Number(retryInMatch[2] ?? 0);
    const secs = Number(retryInMatch[3] ?? 0);
    const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
    if (totalMs > 0) {
      return totalMs;
    }
  }

  const cause = (err as { cause?: unknown }).cause;
  if (depth < 2 && cause) {
    return extractRetryDelayMs(cause, depth + 1);
  }
  return null;
}

export function isDailyQuotaError(err: unknown, depth = 0): boolean {
  if (err instanceof AppError) {
    return err.code === "AI_QUOTA_EXCEEDED";
  }
  if (typeof err === "object" && err !== null) {
    const status =
      (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
    const message = (err as { message?: unknown }).message;
    const details = (err as { details?: unknown }).details;
    const text = [
      typeof message === "string" ? message : "",
      details !== undefined ? JSON.stringify(details) : "",
    ]
      .filter(Boolean)
      .join(" ");

    const is429 = status === 429 || /"code"\s*:\s*429\b|\bstatus\s*[:=]\s*429\b/i.test(text);
    if (is429) {
      const retryAfterSeconds = (err as { retryAfterSeconds?: unknown }).retryAfterSeconds;
      if (typeof retryAfterSeconds === "number" && retryAfterSeconds > 60) {
        return true;
      }
      if (PER_DAY_RE.test(text)) {
        return true;
      }
      const delayMs = extractRetryDelayMs(err);
      if (delayMs !== null && delayMs > 60_000) {
        return true;
      }
    }

    const cause = (err as { cause?: unknown }).cause;
    if (depth < 2 && cause && isDailyQuotaError(cause, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Background paths (ingestion retry, jobs): only an explicit per-day limit is terminal.
 * A 429 asking for a 61 s–15 min wait is retryable; isLongQuotaDelay covers the >15 min cut-off.
 * isDailyQuotaError stays stricter (>60 s) for in-request paths that cannot wait that long.
 */
export function isPerDayQuotaError(err: unknown, depth = 0): boolean {
  if (err instanceof AppError) {
    return err.code === "AI_QUOTA_EXCEEDED";
  }
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const status =
    (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
  const message = (err as { message?: unknown }).message;
  const details = (err as { details?: unknown }).details;
  const text = [
    typeof message === "string" ? message : "",
    details !== undefined ? JSON.stringify(details) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const is429 = status === 429 || /"code"\s*:\s*429\b|\bstatus\s*[:=]\s*429\b/i.test(text);
  if (is429 && PER_DAY_RE.test(text)) {
    return true;
  }
  const cause = (err as { cause?: unknown }).cause;
  return depth < 2 && Boolean(cause) && isPerDayQuotaError(cause, depth + 1);
}

/** Per-day limit, or a provider delay too long to wait out in the background. */
export function isTerminalQuotaError(err: unknown): boolean {
  return isPerDayQuotaError(err) || isLongQuotaDelay(err);
}

export function isLongQuotaDelay(err: unknown): boolean {
  const delayMs = extractRetryDelayMs(err);
  return delayMs !== null && delayMs > DAILY_DELAY_THRESHOLD_MS;
}

export function isRetryableProviderError(err: unknown): boolean {
  return !isDailyQuotaError(err) && isTransientProviderError(err);
}

function isTransientProviderError(err: unknown, depth = 0): boolean {
  if (err instanceof AppError) {
    if (err.code === "AI_UNAVAILABLE") {
      return false;
    }
    return err.statusCode === 429 || err.statusCode >= 500;
  }
  if (typeof err === "object" && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && (status === 429 || status >= 500)) {
      return true;
    }
    const name = (err as { name?: unknown }).name;
    if (name === "AbortError" || name === "TimeoutError" || name === "FetchError") {
      return true;
    }
    const message = (err as { message?: unknown }).message;
    if (name === "TypeError" && typeof message === "string" && /fetch failed/i.test(message)) {
      return true;
    }
    const code = (err as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      [
        "ECONNRESET",
        "ETIMEDOUT",
        "ENOTFOUND",
        "EAI_AGAIN",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_SOCKET",
      ].includes(code)
    ) {
      return true;
    }
    const cause = (err as { cause?: unknown }).cause;
    if (depth < 2 && cause && isTransientProviderError(cause, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function computeBackoffDelayMs(attempts: number, err: unknown): number {
  const exponentialMs = BASE_BACKOFF_DELAY_MS * 2 ** Math.max(1, attempts);
  const providerMs = extractRetryDelayMs(err) ?? 0;
  return Math.max(exponentialMs, providerMs);
}

/** openaiCompat aborts a slow call with a plain Error("Timeout"); Gemini uses TimeoutError/AbortError. */
export function isTimeoutError(err: unknown, depth = 0): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  const message = (err as { message?: unknown }).message;
  if (name === "TimeoutError" || name === "AbortError" || message === "Timeout") {
    return true;
  }
  const cause = (err as { cause?: unknown }).cause;
  return depth < 2 && Boolean(cause) && isTimeoutError(cause, depth + 1);
}

export function isRetryableAsyncError(err: unknown): boolean {
  if (isTerminalQuotaError(err)) {
    return false;
  }
  // Background-only: retrying a timeout inside one request would multiply its latency.
  if (isTimeoutError(err)) {
    return true;
  }
  if (err instanceof AppError) {
    return (
      err.code === "EMBEDDING_FAILED" ||
      err.code === "AI_UNAVAILABLE" ||
      err.statusCode === 429 ||
      err.statusCode >= 500
    );
  }
  return isTransientProviderError(err);
}

/**
 * HTTP 422: the provider refused this particular content (NIM's embedding content-safety check),
 * not the service. Never retried, never marks the provider down; the caller isolates the item.
 */
export function isContentRejectedError(err: unknown): boolean {
  return getErrorStatus(err) === 422;
}

/** Our own limits are not provider outages; another provider would hit the same limit. */
const OWN_LIMIT_CODES = new Set([
  "CONTEXT_LIMIT_EXCEEDED",
  "TOO_MANY_PAGES",
  "NO_TEXT",
  // Our own page renderer failed: not a provider outage, so it must not mark NIM down.
  "PAGE_RENDER_FAILED",
]);

/** HTTP status of a provider error, looking through `cause` (undici wraps some failures). */
export function getErrorStatus(err: unknown, depth = 0): number | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }
  if (err instanceof AppError) {
    return err.statusCode;
  }
  const status =
    (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
  if (typeof status === "number") {
    return status;
  }
  const cause = (err as { cause?: unknown }).cause;
  return depth < 2 && cause ? getErrorStatus(cause, depth + 1) : null;
}

/**
 * Should the other provider take over after this failure? Not the same as "retry":
 * a 403 is never retried, but it is exactly when the fallback is needed.
 * `callerSignal` is the user's own abort (stop button): never fall back for that.
 */
export function shouldFallback(err: unknown, callerSignal?: AbortSignal): boolean {
  if (callerSignal?.aborted || isContentRejectedError(err)) {
    return false;
  }
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : null;
  if (typeof code === "string" && OWN_LIMIT_CODES.has(code)) {
    return false;
  }
  if (code === "AI_UNAVAILABLE" || code === "EMBEDDING_FAILED") {
    return true;
  }
  if (isTerminalQuotaError(err) || isTimeoutError(err)) {
    return true;
  }
  const status = getErrorStatus(err);
  if (status !== null) {
    // 400 too: NIM answers "DEGRADED function cannot be invoked" with a 400 when one model is down,
    // and a request one provider rejects may still suit the other. 422 (content refused) is above.
    return [400, 401, 403, 404, 429].includes(status) || status >= 500;
  }
  return isTransientProviderError(err);
}
