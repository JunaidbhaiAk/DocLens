import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { runIngestionPipeline } from "./pipeline.js";

const POLL_INTERVAL_MS = 15_000;
const MAX_CONCURRENT = 2;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let runningCount = 0;
let polling = false;
const activeTasks = new Set<Promise<void>>();

async function claimNextVersionId(): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "DocumentVersion"
    SET status = 'PROCESSING', attempts = attempts + 1, "updatedAt" = NOW()
    WHERE id IN (
      SELECT id
      FROM "DocumentVersion"
      WHERE status = 'QUEUED'
      ORDER BY "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  return rows[0]?.id ?? null;
}

async function tickWorker(): Promise<void> {
  if (polling || runningCount >= MAX_CONCURRENT) {
    return;
  }
  polling = true;
  try {
    while (runningCount < MAX_CONCURRENT) {
      const versionId = await claimNextVersionId();
      if (!versionId) {
        break;
      }
      runningCount++;
      const task = runIngestionPipeline(versionId)
        .catch((err) => {
          const errName = err instanceof Error ? err.name : "UnknownError";
          logger.error({ versionId, errName }, "Unhandled worker pipeline error");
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
