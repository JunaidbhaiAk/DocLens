import { executeJob } from "../jobs/jobQueue.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { runIngestionPipeline } from "./pipeline.js";

const POLL_INTERVAL_MS = 15_000;
const MAX_CONCURRENT = 2;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let runningCount = 0;
let polling = false;
const activeTasks = new Set<Promise<void>>();

// "id = (...)", not "IN": the subquery then runs once. With IN, Postgres may run it per row and claim
// several, of which only the first is started.
export async function claimNextVersionId(): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "DocumentVersion"
    SET status = 'PROCESSING', attempts = attempts + 1, "runAfter" = NULL, "updatedAt" = NOW()
    WHERE id = (
      SELECT id
      FROM "DocumentVersion"
      WHERE status = 'QUEUED' AND ("runAfter" IS NULL OR "runAfter" <= NOW())
      ORDER BY "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  return rows[0]?.id ?? null;
}

export async function claimNextJobId(): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "Job"
    SET status = 'RUNNING', attempts = attempts + 1, "runAfter" = NULL, "updatedAt" = NOW()
    WHERE id = (
      SELECT id
      FROM "Job"
      WHERE status = 'QUEUED' AND ("runAfter" IS NULL OR "runAfter" <= NOW())
      ORDER BY "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  return rows[0]?.id ?? null;
}

function trackTask(promise: Promise<void>, label: string, id: string): void {
  runningCount++;
  const task = promise
    .catch((err) => {
      const errName = err instanceof Error ? err.name : "UnknownError";
      logger.error({ id, label, errName }, "Unhandled worker task error");
    })
    .finally(() => {
      runningCount--;
      activeTasks.delete(task);
      if (pollTimer) {
        void tickWorker();
      }
    });
  activeTasks.add(task);
}

async function tickWorker(): Promise<void> {
  if (polling || runningCount >= MAX_CONCURRENT) {
    return;
  }
  polling = true;
  try {
    while (runningCount < MAX_CONCURRENT) {
      const versionId = await claimNextVersionId();
      if (versionId) {
        trackTask(runIngestionPipeline(versionId), "version", versionId);
        continue;
      }

      const jobId = await claimNextJobId();
      if (jobId) {
        trackTask(executeJob(jobId), "job", jobId);
        continue;
      }

      break;
    }
  } finally {
    polling = false;
  }
}

export function wakeIngestionWorker(): void {
  if (pollTimer) {
    void tickWorker();
  }
}

export function startIngestionWorker(): void {
  if (pollTimer) {
    return;
  }
  void tickWorker();
  pollTimer = setInterval(() => {
    void tickWorker();
  }, POLL_INTERVAL_MS);
  pollTimer.unref();
  logger.info("Ingestion worker started");
}

export async function stopIngestionWorker(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (activeTasks.size > 0) {
    await Promise.allSettled(Array.from(activeTasks));
  }
}
