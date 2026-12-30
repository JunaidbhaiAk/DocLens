import { embedDocumentsWith } from "../lib/embeddings.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import type { Prisma } from "@prisma/client";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { isDown, isProviderConfigured, markDownForError, type Provider } from "../lib/providerHealth.js";
import { shouldFallback } from "../lib/retryPolicy.js";
import { commitToVersion } from "./versionWrites.js";

const UPDATE_BATCH = 50;

interface MissingRow {
  id: string;
  embedText: string;
  needsPrimary: boolean;
  needsAlt: boolean;
}

function updateVector(
  tx: Prisma.TransactionClient,
  provider: Provider,
  userId: string,
  chunkId: string,
  vector: number[],
) {
  const vecStr = `[${vector.join(",")}]`;
  // Two fixed statements: a column name cannot be a bind parameter.
  return provider === "gemini"
    ? tx.$executeRaw`UPDATE "Chunk" SET "embedding" = ${vecStr}::vector WHERE id = ${chunkId}::uuid AND "userId" = ${userId}::uuid`
    : tx.$executeRaw`UPDATE "Chunk" SET "embeddingAlt" = ${vecStr}::vector WHERE id = ${chunkId}::uuid AND "userId" = ${userId}::uuid`;
}

async function fillColumn(
  job: ClaimedJob,
  signal: AbortSignal,
  provider: Provider,
  rows: MissingRow[],
): Promise<void> {
  if (isDown(provider, "embed")) {
    // Throwing hands the wait to the normal job retry/backoff instead of hammering a dead key.
    throw new AppError(503, "AI_UNAVAILABLE", "Embedding provider is temporarily unavailable.");
  }
  let vectors: Array<number[] | null>;
  try {
    vectors = await embedDocumentsWith(
      provider,
      rows.map((row) => row.embedText),
    );
  } catch (err) {
    if (shouldFallback(err)) {
      markDownForError(provider, err, "embed");
    }
    throw err;
  }
  for (let i = 0; i < rows.length; i += UPDATE_BATCH) {
    const batch = rows.slice(i, i + UPDATE_BATCH);
    await commitToVersion(job, signal, async (tx) => {
      for (const [offset, row] of batch.entries()) {
        const vector = vectors[i + offset];
        if (vector === undefined) {
          throw new AppError(503, "EMBEDDING_FAILED", "Embedding count mismatch from AI provider.");
        }
        // null: the provider refused this chunk's content; it stays without a vector in this column.
        if (vector !== null) await updateVector(tx, provider, job.userId, row.id, vector);
      }
    });
  }
}

/** EMBED_BACKFILL job: give every chunk of a version a vector in both columns. */
export async function executeEmbedBackfill(
  job: ClaimedJob,
  signal: AbortSignal,
): Promise<JobOutcome> {
  const { userId, targetId: versionId } = job;
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, userId },
    select: { id: true },
  });
  if (!version) {
    return NOTHING_TO_WRITE;
  }

  const rows = await prisma.$queryRaw<MissingRow[]>`
    SELECT id, "embedText",
      ("embedding" IS NULL) AS "needsPrimary",
      ("embeddingAlt" IS NULL) AS "needsAlt"
    FROM "Chunk"
    WHERE "versionId" = ${versionId}::uuid AND "userId" = ${userId}::uuid
      AND ("embedding" IS NULL OR "embeddingAlt" IS NULL)
    ORDER BY "chunkIndex" ASC
  `;

  let firstError: unknown;
  for (const provider of ["gemini", "openai"] as const) {
    const targets = rows.filter((row) => (provider === "gemini" ? row.needsPrimary : row.needsAlt));
    if (targets.length === 0 || !isProviderConfigured(provider)) {
      continue;
    }
    try {
      await fillColumn(job, signal, provider, targets);
    } catch (err) {
      firstError ??= err;
    }
  }
  if (firstError !== undefined) {
    throw firstError;
  }
  return NOTHING_TO_WRITE;
}
