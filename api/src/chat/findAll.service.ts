import { setTimeout as sleep } from "node:timers/promises";
import { env } from "../env.js";
import { extractFindAllItems } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import { isContentRejectedError } from "../lib/retryPolicy.js";
import { readingDetail } from "./chatSteps.js";
import {
  makeBatches,
  mergeItems,
  verifyBatchItems,
  type FindAllItem,
  type StoredCoverage,
} from "./findAll.js";
import { formatSourcesBlock } from "./prompts.js";
import { listFindAllChunks, retrieveChunks, type RetrievedChunk } from "./retrieval.js";

/** A few batches at a time: fast enough, and gentle on free-tier rate limits. Not the ingestion slot. */
const FIND_ALL_CONCURRENCY = 3;
/** The reading step updates about once a second. */
const PROGRESS_INTERVAL_MS = 1000;
/**
 * The one retry of failed batches at the end of a scan. A rate limit needs quiet time, so a batch is
 * retried no sooner than `quietMs` after it was first sent. `budgetMs` caps the whole retry phase,
 * waiting included. An object so tests can shorten it.
 */
export const FIND_ALL_RETRY = { quietMs: 30_000, budgetMs: 60_000 };
/** RRF candidate pool (30 vector + 30 keyword) used only to order the chunks the cap cuts in. */
const RANKED_POOL = 60;

// ponytail: per-process set. With several API instances one user could run one Find all per
// instance; a DB-backed lock is the fix when the API is scaled out.
const running = new Set<string>();

export function tryAcquireFindAll(userId: string): boolean {
  if (running.has(userId)) {
    return false;
  }
  running.add(userId);
  return true;
}

export function releaseFindAll(userId: string): void {
  running.delete(userId);
}

export interface FindAllScan {
  items: FindAllItem[];
  /** itemsShown starts equal to itemsFound; the caller lowers it when the answer is trimmed. */
  coverage: StoredCoverage;
  batches: number;
  /** Batches sent a second time after the first pass. */
  retriedBatches: number;
  failedBatches: number;
  allFailed: boolean;
  /** The last batch error, so the caller can classify it (daily quota or unavailable). */
  lastError: unknown;
  scanMs: number;
}

type StatusEmitter = (event: "status", data: unknown) => void;

async function runLimited<T>(
  jobs: T[],
  limit: number,
  signal: AbortSignal | undefined,
  work: (job: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    // No new batch starts once the user pressed stop.
    while (!signal?.aborted) {
      const index = next++;
      const job = jobs[index];
      if (job === undefined) {
        return;
      }
      await work(job, index);
    }
  });
  await Promise.all(runners);
}

/**
 * Reads every chunk in scope (up to FIND_ALL_MAX_CHUNKS) in batches and returns the verified,
 * deduped items plus the coverage. Null when the user stopped it. Batches that fail are retried once
 * after the others finish; one that still fails is counted unread, not fatal.
 */
export async function scanForItems(params: {
  userId: string;
  /** The standalone question (the rewrite for follow-ups): extraction sees no chat history. */
  question: string;
  scopeDocumentIds: string[];
  emit: StatusEmitter;
  signal?: AbortSignal;
}): Promise<FindAllScan | null> {
  const startedAt = Date.now();
  const { userId, question, scopeDocumentIds, emit, signal } = params;

  const ranked = await retrieveChunks(userId, question, scopeDocumentIds, {
    topK: RANKED_POOL,
    perDocument: RANKED_POOL,
  });
  if (signal?.aborted) {
    return null;
  }
  const list = await listFindAllChunks(userId, scopeDocumentIds, ranked.chunks, env.FIND_ALL_MAX_CHUNKS);
  if (signal?.aborted) {
    return null;
  }

  const batches = makeBatches(list.chunks);
  const results: Array<FindAllItem[] | null> = batches.map(() => null);
  // Passages actually read: failed batches stay out, so the step never claims more than the receipt.
  let readCount = 0;
  let lastEmitAt = 0;
  let lastEmitRead = -1;
  const emitProgress = (force: boolean) => {
    const now = Date.now();
    if (readCount === lastEmitRead || (!force && now - lastEmitAt < PROGRESS_INTERVAL_MS)) {
      return;
    }
    lastEmitAt = now;
    lastEmitRead = readCount;
    emit("status", {
      stage: "reading",
      text: `Reading every passage… ${readCount} of ${list.chunks.length}`,
      detail: readingDetail(readCount, list.chunks.length),
    });
  };
  if (list.chunks.length > 0) {
    emitProgress(true);
  }

  // A batch whose model output was partly discarded keeps its valid items but is not "read".
  const partial = new Set<number>();
  let lastError: unknown = null;
  const sentAt = new Map<number, number>();
  const retryable = new Set<number>();
  const readBatch = async (batch: RetrievedChunk[], index: number, batchSignal: AbortSignal | undefined) => {
    sentAt.set(index, Date.now());
    retryable.delete(index);
    try {
      const { items: raw, dropped } = await extractFindAllItems({
        question,
        sourcesBlock: batchSourcesBlock(batch),
        ...(batchSignal ? { signal: batchSignal } : {}),
      });
      results[index] = verifyBatchItems(raw, batch);
      if (dropped > 0) {
        partial.add(index);
        logger.warn({ batchIndex: index, chunkCount: batch.length, dropped }, "Find all batch output partly discarded");
      } else {
        readCount += batch.length;
      }
    } catch (err) {
      lastError = err;
      // A safety refusal is about the text itself, so sending it again cannot help.
      if (!isContentRejectedError(err)) {
        retryable.add(index);
      }
      if (!signal?.aborted) {
        const errName = err instanceof Error ? err.name : "UnknownError";
        logger.warn({ batchIndex: index, chunkCount: batch.length, errName }, "Find all batch failed");
      }
    }
    emitProgress(false);
  };
  await runLimited(batches, FIND_ALL_CONCURRENCY, signal, (batch, index) => readBatch(batch, index, signal));

  // Every batch failing means the providers are down: report that now instead of waiting.
  const toRetry = results.some((r) => r !== null) ? [...retryable] : [];
  if (toRetry.length > 0 && !signal?.aborted) {
    emitProgress(true);
    const budget = AbortSignal.timeout(FIND_ALL_RETRY.budgetMs);
    const retrySignal = signal ? AbortSignal.any([signal, budget]) : budget;
    const lastSentAt = Math.max(...toRetry.map((i) => sentAt.get(i) ?? 0));
    const waitMs = Math.max(0, lastSentAt + FIND_ALL_RETRY.quietMs - Date.now());
    await sleep(waitMs, undefined, { signal: retrySignal }).catch(() => undefined);
    await runLimited(toRetry, FIND_ALL_CONCURRENCY, retrySignal, (index) =>
      readBatch(batches[index] ?? [], index, retrySignal),
    );
  }
  if (signal?.aborted) {
    return null;
  }
  emitProgress(true);

  const items = mergeItems(results.flatMap((r) => r ?? []));
  const unreadBatch = (i: number) => results[i] === null || partial.has(i);
  const failedChunks = batches.reduce((sum, b, i) => sum + (unreadBatch(i) ? b.length : 0), 0);
  const documentIds = [...new Set(list.chunks.map((c) => c.documentId))];
  return {
    items,
    coverage: {
      read: list.chunks.length - failedChunks,
      total: list.total,
      failed: failedChunks,
      documents: list.documents,
      documentIds,
      itemsFound: items.length,
      itemsShown: items.length,
    },
    batches: batches.length,
    retriedBatches: toRetry.length,
    failedBatches: batches.filter((_, i) => unreadBatch(i)).length,
    // Every batch threw after retry and fallback: the providers are down, not "no match".
    allFailed: batches.length > 0 && results.every((r) => r === null),
    lastError,
    scanMs: Date.now() - startedAt,
  };
}

function batchSourcesBlock(batch: RetrievedChunk[]): string {
  return formatSourcesBlock(
    batch.map((chunk, idx) => ({
      id: idx + 1,
      documentTitle: chunk.documentTitle,
      versionNumber: chunk.versionNumber,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      sectionPath: chunk.sectionPath,
      content: chunk.content,
    })),
  );
}
