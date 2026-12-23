import { unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runWorkerStartup, startHourlyCleanup, stopHourlyCleanup } from "./ingestion/cleanup.js";
import { startDispatcher, stopDispatcher } from "./jobs/dispatcher.js";
import { runJob } from "./jobs/jobRunner.js";
import { closeQueues } from "./jobs/queue.js";
import { type QueueWorkersHandle, startQueueWorkers } from "./jobs/queueWorkers.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { startProviderHealthSync, stopProviderHealthSync } from "./lib/providerHealth.js";
import { closeValkey, connectValkey } from "./lib/valkey.js";
import {
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_PATH,
} from "./workerHealth.js";

export const WORKER_SHUTDOWN_GRACE_MS = 60_000;
const HEARTBEAT_QUERY_TIMEOUT_MS = 4_000;
const FORCE_CLOSE_TIMEOUT_MS = 2_000;

export interface WorkerShutdownDeps {
  stopHourlyCleanup: () => void;
  stopDispatcher: () => Promise<void>;
  drainWorkers: () => Promise<void>;
  cancelWorkers: (reason: string) => void;
  closeWorkers: (force: boolean) => Promise<void>;
  stopProviderHealthSync: () => void;
  stopHeartbeat: () => void;
  closeQueues: () => Promise<void>;
  closeValkey: () => Promise<void>;
  disconnectDb: () => Promise<void>;
  exit: (code: number) => void;
  graceMs?: number;
  heartbeatPath?: string;
}

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatInFlight = false;
let dbOutageLogged = false;

async function checkDbAndTouchHeartbeat(heartbeatPath: string): Promise<void> {
  if (heartbeatInFlight) {
    return;
  }
  heartbeatInFlight = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Postgres heartbeat query timed out")),
          HEARTBEAT_QUERY_TIMEOUT_MS,
        );
        timer.unref?.();
      }),
    ]);
    await writeFile(heartbeatPath, String(Date.now()), "utf8");
    if (dbOutageLogged) {
      dbOutageLogged = false;
      logger.info("Worker Postgres heartbeat restored");
    }
  } catch (err) {
    if (!dbOutageLogged) {
      dbOutageLogged = true;
      const errName = err instanceof Error ? err.name : "Error";
      logger.warn({ errName }, "Worker Postgres heartbeat failed");
    }
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    heartbeatInFlight = false;
  }
}

export function startHeartbeat(heartbeatPath: string = WORKER_HEARTBEAT_PATH): void {
  if (heartbeatTimer) {
    return;
  }
  void checkDbAndTouchHeartbeat(heartbeatPath);
  heartbeatTimer = setInterval(() => {
    void checkDbAndTouchHeartbeat(heartbeatPath);
  }, WORKER_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
}

export function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

async function removeHeartbeatFile(heartbeatPath: string): Promise<void> {
  await unlink(heartbeatPath).catch(() => undefined);
}

async function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Builds the SIGTERM/SIGINT handler. A first signal stops taking new work, waits up to graceMs
 * for running jobs while keeping Postgres/Valkey open, then aborts them and closes resources in
 * dependency order. A second signal exits immediately.
 */
export function createShutdownHandler(deps: WorkerShutdownDeps): (signal: string) => Promise<void> {
  const graceMs = deps.graceMs ?? WORKER_SHUTDOWN_GRACE_MS;
  const heartbeatPath = deps.heartbeatPath ?? WORKER_HEARTBEAT_PATH;
  let shuttingDown = false;

  return async (signal: string): Promise<void> => {
    if (shuttingDown) {
      logger.warn({ signal }, "Second shutdown signal received; exiting immediately");
      deps.exit(1);
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "Shutting down worker");

    deps.stopHourlyCleanup();
    await deps.stopDispatcher().catch(() => undefined);

    const timedOut = await waitWithTimeout(
      deps.drainWorkers().catch(() => undefined),
      graceMs,
    );
    if (timedOut) {
      logger.warn({ graceMs }, "Worker shutdown grace period expired; aborting running jobs");
      deps.cancelWorkers("Worker shutting down");
    }

    await waitWithTimeout(
      deps.closeWorkers(true).catch(() => undefined),
      FORCE_CLOSE_TIMEOUT_MS,
    );
    deps.stopProviderHealthSync();
    deps.stopHeartbeat();
    await removeHeartbeatFile(heartbeatPath);
    await deps.closeQueues().catch(() => undefined);
    await deps.closeValkey().catch(() => undefined);
    // Disconnect Postgres last so running jobs can still commit results until drain finishes.
    await deps.disconnectDb().catch(() => undefined);
    deps.exit(timedOut ? 1 : 0);
  };
}

export async function startWorker(heartbeatPath: string = WORKER_HEARTBEAT_PATH): Promise<{
  shutdown: (signal: string) => Promise<void>;
}> {
  let workers: QueueWorkersHandle | null = null;
  const shutdown = createShutdownHandler({
    stopHourlyCleanup,
    stopDispatcher,
    drainWorkers: async () => {
      if (workers) {
        await workers.drain();
      }
    },
    cancelWorkers: (reason) => workers?.cancelAll(reason),
    closeWorkers: async (force) => {
      if (workers) {
        await workers.close(force);
      }
    },
    stopProviderHealthSync,
    stopHeartbeat,
    closeQueues,
    closeValkey,
    disconnectDb: () => prisma.$disconnect(),
    exit: (code) => process.exit(code),
    heartbeatPath,
  });

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  void connectValkey();
  startProviderHealthSync();
  await runWorkerStartup();
  startHourlyCleanup();
  workers = await startQueueWorkers({ run: (jobId, signal) => runJob(jobId, { signal }) });
  startDispatcher();
  startHeartbeat(heartbeatPath);
  logger.info("DocLens worker started");

  return { shutdown };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  startWorker().catch(async (err: unknown) => {
    const errName = err instanceof Error ? err.name : "UnknownError";
    const errMessage = err instanceof Error ? err.message : "Failed to start worker";
    logger.error({ errName, errMessage }, "Fatal worker startup error");
    stopHeartbeat();
    stopHourlyCleanup();
    stopProviderHealthSync();
    await stopDispatcher().catch(() => undefined);
    await closeQueues().catch(() => undefined);
    await closeValkey().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
}
