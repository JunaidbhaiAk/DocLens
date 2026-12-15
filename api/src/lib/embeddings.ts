import { env } from "../env.js";
import { AppError } from "./errors.js";
import { getGenAiClient, withIngestionLlmSlot } from "./geminiClient.js";
import { withProviderRetry } from "./llm.js";

const EMBED_BATCH_SIZE = 100;
const EMBED_TIMEOUT_MS = 30_000;

export type EmbeddingTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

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

// Embeddings ALWAYS use Gemini (EMBEDDING_MODEL); switching providers would require re-indexing and migrating pgvector dimensions (1536).
async function embedBatch(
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

export async function embedDocuments(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const results: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const vectors = await embedBatch(batch, "RETRIEVAL_DOCUMENT", true);
    results.push(...vectors);
  }
  return results;
}

export async function embedQuery(text: string): Promise<number[]> {
  const vectors = await embedBatch([text], "RETRIEVAL_QUERY", false);
  const first = vectors[0];
  if (!first) {
    throw new AppError(503, "EMBEDDING_FAILED", "Missing query embedding.");
  }
  return first;
}
