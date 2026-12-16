import { readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { enqueueJob } from "../jobs/jobStore.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { isProviderConfigured } from "../lib/providerHealth.js";

const HOURLY_INTERVAL_MS = 60 * 60 * 1000;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

export async function recoverInterruptedVersions(): Promise<void> {
  const interrupted = await prisma.documentVersion.findMany({
    where: { status: "PROCESSING" },
    select: { id: true, attempts: true },
  });

  for (const version of interrupted) {
    await prisma.chunk.deleteMany({ where: { versionId: version.id } });
    if (version.attempts >= 3) {
      await prisma.documentVersion.update({
        where: { id: version.id },
        data: {
          status: "FAILED",
          stage: null,
          runAfter: null,
          errorCode: "INTERRUPTED",
          errorMessage: "Processing was interrupted repeatedly. Please upload again.",
        },
      });
    } else {
      await prisma.documentVersion.update({
        where: { id: version.id },
        data: {
          status: "QUEUED",
          stage: null,
          runAfter: null,
        },
      });
    }
  }

  if (interrupted.length > 0) {
    logger.info({ count: interrupted.length }, "Recovered interrupted document versions");
  }

  const interruptedJobs = await prisma.job.findMany({
    where: { status: "RUNNING" },
    select: { id: true, attempts: true },
  });
  for (const job of interruptedJobs) {
    if (job.attempts >= 3) {
      await prisma.job.update({
        where: { id: job.id },
        data: { status: "FAILED", runAfter: null, errorCode: "INTERRUPTED" },
      });
    } else {
      await prisma.job.update({
        where: { id: job.id },
        data: { status: "QUEUED", runAfter: null },
      });
    }
  }
  if (interruptedJobs.length > 0) {
    logger.info({ count: interruptedJobs.length }, "Recovered interrupted background jobs");
  }
}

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

export async function sweepOrphanFiles(): Promise<void> {
  const uploadRoot = resolve(env.UPLOAD_DIR);
  let userDirs: string[];
  try {
    userDirs = await readdir(uploadRoot);
  } catch {
    return;
  }

  const versions = await prisma.documentVersion.findMany({
    select: { storageKey: true },
  });
  const activeKeys = new Set(versions.map((v) => v.storageKey));

  let removedCount = 0;
  for (const userId of userDirs) {
    if (userId.startsWith(".")) {
      continue;
    }
    const userPath = join(uploadRoot, userId);
    let files: string[];
    try {
      files = await readdir(userPath);
    } catch {
      continue;
    }

    for (const versionId of files) {
      const storageKey = `${userId}/${versionId}`;
      if (!activeKeys.has(storageKey)) {
        await rm(join(userPath, versionId), { recursive: true, force: true }).catch(
          () => undefined,
        );
        removedCount++;
      }
    }

    const remaining = await readdir(userPath).catch(() => []);
    if (remaining.length === 0) {
      await rm(userPath, { recursive: true, force: true }).catch(() => undefined);
    }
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

export async function runStartupCleanup(): Promise<void> {
  await recoverInterruptedVersions();
  await enqueueEmbedBackfills();
  await sweepOrphanFiles();
  await cleanupExpiredSessions();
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
  }, HOURLY_INTERVAL_MS);
  cleanupTimer.unref();
}

export function stopHourlyCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}
