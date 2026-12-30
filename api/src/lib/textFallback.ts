import { AppError } from "./errors.js";
import {
  isDown,
  isProviderConfigured,
  logProviderFallback,
  markDownForError,
  otherProvider,
  type Provider,
} from "./providerHealth.js";
import { shouldFallback } from "./retryPolicy.js";

/** The model gave nothing usable. Falls back like an outage, but callers may still degrade softly. */
export class InvalidModelOutputError extends AppError {
  constructor() {
    super(503, "AI_UNAVAILABLE", "AI returned no usable output.");
    this.name = "InvalidModelOutputError";
  }
}

export interface TextFallbackOptions<T> {
  primaryModel: string;
  /** Model on the OTHER provider. Empty string disables the fallback for this role. */
  fallbackModel: string;
  run: Record<Provider, (model: string) => Promise<T>>;
  /** The caller's own abort (stop button). Never falls back for it. */
  signal?: AbortSignal;
  /** streamAnswer: false once a token has been sent, so two answers never share one reply. */
  canFallback?: () => boolean;
}

/**
 * Run `run[primary]`; when the provider fails (or is marked down) run the other provider once.
 * If the fallback also fails, the PRIMARY's error is thrown so existing error paths stay unchanged.
 */
export async function withTextFallback<T>(
  op: string,
  primary: Provider,
  opts: TextFallbackOptions<T>,
): Promise<T> {
  const fallback = otherProvider(primary);
  const fallbackConfigured = opts.fallbackModel.trim() !== "" && isProviderConfigured(fallback);
  // Breaker marks are guesses (one 503 marks a provider down for 60 s). Skipping a marked fallback
  // up front is fine while the primary works, but once the primary has failed the fallback is the
  // last hope, so it is tried even when marked down (same rule as embeddings' usableProviders).
  const fallbackReady = fallbackConfigured && !isDown(fallback);

  let fallbackTried = false;
  if (fallbackReady && isDown(primary)) {
    fallbackTried = true;
    try {
      return await opts.run[fallback](opts.fallbackModel);
    } catch (err) {
      if (!shouldFallback(err, opts.signal) || opts.canFallback?.() === false) {
        throw err;
      }
      markDownForError(fallback, err);
      // Both unhealthy: let the primary run so the caller sees its real error.
    }
  }

  try {
    return await opts.run[primary](opts.primaryModel);
  } catch (primaryErr) {
    if (!shouldFallback(primaryErr, opts.signal) || opts.canFallback?.() === false) {
      throw primaryErr;
    }
    markDownForError(primary, primaryErr);
    if (!fallbackConfigured || fallbackTried) {
      throw primaryErr;
    }
    logProviderFallback(op, primary, fallback, primaryErr);
    try {
      return await opts.run[fallback](opts.fallbackModel);
    } catch (fallbackErr) {
      if (shouldFallback(fallbackErr, opts.signal)) {
        markDownForError(fallback, fallbackErr);
      }
      throw primaryErr;
    }
  }
}
