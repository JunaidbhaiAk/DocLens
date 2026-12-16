import { env } from "../env.js";
import { AppError } from "./errors.js";
import { getGenAiClient, withIngestionLlmSlot } from "./geminiClient.js";
import { withProviderRetry } from "./llm.js";
import { embedTexts, type EmbedInputType } from "./openaiCompat.js";
import {
  isDown,
  isProviderConfigured,
  logProviderFallback,
  markDownForError,
  type Provider,
} from "./providerHealth.js";
import { logger } from "./logger.js";
import { isContentRejectedError, shouldFallback } from "./retryPolicy.js";

const EMBED_BATCH_SIZE = 100;
const ALT_EMBED_BATCH_SIZE = 32;
const EMBED_TIMEOUT_MS = 30_000;

export type EmbeddingTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";
/** `embedding` holds Gemini vectors, `embeddingAlt` the OpenAI-compatible (NIM) ones. */
export type EmbeddingColumn = "embedding" | "embeddingAlt";

export interface DocumentEmbeddings {
  /** Gemini vectors (`embedding` column); null if that provider was skipped or failed. */
  primary: Array<number[] | null> | null;
  /**
   * NIM vectors (`embeddingAlt` column); null if that provider was skipped or failed. An entry is
   * null when NIM refused that one chunk's content (422): it keeps no alt vector, nothing else.
   */
  alt: Array<number[] | null> | null;
}

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (const val of vec) {
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    return vec;
  }
  return vec.map((val) => val / norm);
}

async function geminiBatch(
  texts: string[],
  taskType: EmbeddingTaskType,
  useIngestionLimiter: boolean,
): Promise<number[][]> {
  const ai = getGenAiClient();
  const call = () =>
    withProviderRetry(() =>
      ai.models.embedContent({
        model: env.EMBEDDING_MODEL,
        contents: texts,
        config: {
          taskType,
          outputDimensionality: env.EMBEDDING_DIM,
          abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
        },
      }),
    );
  const response = useIngestionLimiter ? await withIngestionLlmSlot(call) : await call();

  const embeddings = response.embeddings ?? [];
  if (embeddings.length !== texts.length) {
    throw new AppError(503, "EMBEDDING_FAILED", "Embedding count mismatch from AI provider.");
  }

  return embeddings.map((item) => {
    const values = item.values;
    if (!values || values.length !== env.EMBEDDING_DIM) {
      throw new AppError(503, "EMBEDDING_FAILED", "Unexpected embedding dimension.");
    }
    return l2Normalize(values);
  });
}

async function altBatch(
  texts: string[],
  inputType: EmbedInputType,
  useIngestionLimiter: boolean,
): Promise<number[][]> {
  const vectors = await embedTexts(env.EMBEDDING_ALT_MODEL, texts, inputType, {
    dim: env.EMBEDDING_ALT_DIM,
    timeoutMs: EMBED_TIMEOUT_MS,
    runCall: (fn) =>
      useIngestionLimiter ? withIngestionLlmSlot(() => withProviderRetry(fn)) : withProviderRetry(fn),
  });
  return vectors.map(l2Normalize);
}

/**
 * Providers worth calling now. The breaker marks are guesses (a 429 burst marks NIM down for 60 s),
 * so when EVERY configured provider is marked down, try them all: a call that may fail beats
 * failing without a call.
 */
function usableProviders(order: Provider[]): Provider[] {
  const configured = order.filter(isProviderConfigured);
  const healthy = configured.filter((p) => !isDown(p));
  return healthy.length > 0 ? healthy : configured;
}

/**
 * One NIM batch. If the provider refuses the batch's content (422), embed it one chunk at a time and
 * leave the refused chunks null, so a single bad chunk cannot fail the whole document. A 422 is not
 * retried and says nothing about the service, so the breaker is untouched.
 */
async function altDocumentBatch(batch: string[]): Promise<Array<number[] | null>> {
  try {
    return await altBatch(batch, "passage", true);
  } catch (err) {
    if (!isContentRejectedError(err)) {
      throw err;
    }
    if (batch.length === 1) {
      return [null];
    }
  }
  const results: Array<number[] | null> = [];
  for (const text of batch) {
    results.push((await altDocumentBatch([text]))[0] ?? null);
  }
  return results;
}

/**
 * Embed chunks with ONE provider (no breaker, no fallback). The backfill job uses this directly.
 * An entry is null only when NIM refused that chunk's content.
 */
export async function embedDocumentsWith(
  provider: Provider,
  texts: string[],
): Promise<Array<number[] | null>> {
  const batchSize = provider === "gemini" ? EMBED_BATCH_SIZE : ALT_EMBED_BATCH_SIZE;
  const results: Array<number[] | null> = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    results.push(
      ...(provider === "gemini"
        ? await geminiBatch(batch, "RETRIEVAL_DOCUMENT", true)
        : await altDocumentBatch(batch)),
    );
  }
  const rejected = results.filter((vector) => vector === null).length;
  if (rejected > 0) {
    // A count only: never the chunk text.
    logger.warn({ provider, rejected, total: texts.length }, "Embedding provider rejected chunk content");
  }
  return results;
}

/**
 * Both providers, in parallel, so every chunk can be searched whichever provider is up later.
 * A provider that is unconfigured or marked down is skipped (null), not an error.
 * Throws only when neither side produced vectors.
 */
export async function embedDocuments(texts: string[]): Promise<DocumentEmbeddings> {
  if (texts.length === 0) {
    return { primary: [], alt: [] };
  }

  const usable = usableProviders(["gemini", "openai"]);
  const run = async (provider: Provider): Promise<Array<number[] | null> | null> => {
    if (!usable.includes(provider)) {
      return null;
    }
    try {
      return await embedDocumentsWith(provider, texts);
    } catch (err) {
      if (shouldFallback(err)) {
        markDownForError(provider, err);
      }
      throw err;
    }
  };

  const [gemini, alt] = await Promise.allSettled([run("gemini"), run("openai")]);
  if (gemini.status === "rejected" && alt.status === "fulfilled" && alt.value) {
    logProviderFallback("embedDocuments", "gemini", "openai", gemini.reason);
  }
  if (alt.status === "rejected" && gemini.status === "fulfilled" && gemini.value) {
    logProviderFallback("embedDocuments", "openai", "gemini", alt.reason);
  }
  const primary = gemini.status === "fulfilled" ? gemini.value : null;
  const altVectors = alt.status === "fulfilled" ? alt.value : null;
  if (primary === null && altVectors === null) {
    const failure = [gemini, alt].find((r) => r.status === "rejected");
    if (failure?.status === "rejected") {
      throw failure.reason;
    }
    throw new AppError(503, "EMBEDDING_FAILED", "No embedding provider is available.");
  }
  return { primary, alt: altVectors };
}

/**
 * Embed a question with the first healthy provider. The result names the column it must be
 * searched against: a Gemini vector cannot be compared with NIM vectors.
 * Returns null when no provider answers, so the caller can run keyword-only retrieval.
 */
export async function embedQuery(
  text: string,
): Promise<{ column: EmbeddingColumn; vector: number[] } | null> {
  const order: Provider[] = env.EMBEDDING_PRIMARY === "alt" ? ["openai", "gemini"] : ["gemini", "openai"];
  const candidates = usableProviders(order);

  for (const [index, provider] of candidates.entries()) {
    try {
      const vectors =
        provider === "gemini"
          ? await geminiBatch([text], "RETRIEVAL_QUERY", false)
          : await altBatch([text], "query", false);
      const vector = vectors[0];
      if (!vector) {
        throw new AppError(503, "EMBEDDING_FAILED", "Missing query embedding.");
      }
      return { column: provider === "gemini" ? "embedding" : "embeddingAlt", vector };
    } catch (err) {
      if (!shouldFallback(err)) {
        throw err;
      }
      markDownForError(provider, err);
      logProviderFallback("embedQuery", provider, candidates[index + 1] ?? "keyword-only", err);
    }
  }
  return null;
}
