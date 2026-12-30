import { Prisma } from "@prisma/client";
import { sweepExpiredAnswerStreams } from "../chat/streamQueries.js";
import { enqueueJob } from "../jobs/jobStore.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { isProviderConfigured } from "../lib/providerHealth.js";
import { ensureBucket, isStorageKey, listStoredFiles, removeFileIfExists } from "../lib/storage.js";
import { sweepParsedText } from "./parsedText.js";

const HOURLY_INTERVAL_MS = 60 * 60 * 1000;
// A newer object may belong to an upload whose database row is not written yet.
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
const SWEEP_BATCH = 500;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

/** Queue a backfill for every live version that has chunks missing a vector the provider could supply. */
export async function enqueueEmbedBackfills(): Promise<void> {
  const missing: Prisma.Sql[] = [];
  if (isProviderConfigured("gemini")) {
    missing.push(Prisma.sql`c."embedding" IS NULL`);
  }
  if (isProviderConfigured("openai")) {
    missing.push(Prisma.sql`c."embeddingAlt" IS NULL`);
  }
  if (missing.length === 0) {
    return;
  }

  const versions = await prisma.$queryRaw<Array<{ versionId: string; userId: string }>>`
    SELECT DISTINCT c."versionId", c."userId"
    FROM "Chunk" c
    JOIN "Document" d ON d."currentVersionId" = c."versionId"
    JOIN "DocumentVersion" dv ON dv.id = c."versionId" AND dv.status = 'READY'
    WHERE (${Prisma.join(missing, " OR ")})
  `;
  for (const row of versions) {
    await enqueueJob(row.userId, "EMBED_BACKFILL", row.versionId);
  }
  if (versions.length > 0) {
    logger.info({ count: versions.length }, "Queued embedding backfill jobs");
  }
}

async function removeOrphans(keys: string[]): Promise<number> {
  const versions = await prisma.documentVersion.findMany({
    where: { storageKey: { in: keys } },
    select: { storageKey: true, errorCode: true },
  });
  // An infected version does not protect its file: this finishes a removal that failed. Filtered here
  // because `not` in the query would also skip every version without an error, and delete its file.
  const known = new Set(
    versions.filter((v) => v.errorCode !== "FILE_INFECTED").map((v) => v.storageKey),
  );
  let removed = 0;
  for (const key of keys) {
    if (!known.has(key) && (await removeFileIfExists(key))) removed++;
  }
  return removed;
}

/**
 * Removes objects no version points at. The bucket is listed before the database is asked, so a
 * file saved in between is never judged against a list that is older than it.
 */
export async function sweepOrphanFiles(now: number = Date.now()): Promise<void> {
  let removedCount = 0;
  try {
    let batch: string[] = [];
    for await (const { key, lastModified } of listStoredFiles()) {
      if (now - lastModified.getTime() < ORPHAN_MIN_AGE_MS || !isStorageKey(key)) continue;
      batch.push(key);
      if (batch.length === SWEEP_BATCH) {
        removedCount += await removeOrphans(batch);
        batch = [];
      }
    }
    if (batch.length > 0) removedCount += await removeOrphans(batch);
  } catch (err) {
    // Not fatal: the next hourly run tries again.
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ errName }, "Could not sweep orphan files");
  }

  if (removedCount > 0) {
    logger.info({ removedCount }, "Swept orphan upload files");
  }
}

export async function cleanupExpiredSessions(): Promise<void> {
  const result = await prisma.session.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  if (result.count > 0) {
    logger.info({ count: result.count }, "Cleaned up expired sessions");
  }
}

function warnSkipped(task: string): (err: unknown) => void {
  return (err) => {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ task, errName }, "Worker startup task failed");
  };
}

/**
 * Housekeeping when a worker starts. No step may stop the start. Several workers may run it at once:
 * deletes are repeatable, and a backfill job that is already active is not created again.
 */
export async function runWorkerStartup(): Promise<void> {
  // Outside Docker nothing else creates the bucket.
  await ensureBucket().catch(warnSkipped("bucket"));
  await sweepOrphanFiles().catch(warnSkipped("orphan files"));
  await enqueueEmbedBackfills().catch(warnSkipped("embedding backfill"));
  await cleanupExpiredSessions().catch(warnSkipped("sessions"));
  await sweepParsedText().catch(warnSkipped("parsed text"));
  await sweepExpiredAnswerStreams().catch(warnSkipped("answer streams"));
}

export function startHourlyCleanup(): void {
  if (cleanupTimer) {
    return;
  }
  cleanupTimer = setInterval(() => {
    void sweepOrphanFiles().catch(() => undefined);
    // Heals gaps left by a provider outage without waiting for a restart.
    void enqueueEmbedBackfills().catch(() => undefined);
    void cleanupExpiredSessions().catch(() => undefined);
    void sweepParsedText().catch(() => undefined);
    void sweepExpiredAnswerStreams().catch(() => undefined);
  }, HOURLY_INTERVAL_MS);
  cleanupTimer.unref();
}

export function stopHourlyCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}
