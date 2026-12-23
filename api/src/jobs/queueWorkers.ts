import { type Job as BullJob, Worker } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import {
  DOCUMENTS_QUEUE,
  ensureGlobalConcurrency,
  EXTRAS_QUEUE,
  extractSafeRedisError,
  type GlobalConcurrencyLimits,
  type JobPayload,
  QUEUE_PREFIX,
  type QueueName,
} from "./queue.js";

const WORKER_LOCK_DURATION_MS = 60_000;
const WORKER_LOCK_RENEW_MS = 20_000;
const WORKER_STALLED_INTERVAL_MS = 30_000;
const MAX_RETRY_DELAY_MS = 5_000;

export type JobRunnerFn = (jobId: string, signal?: AbortSignal) => Promise<void>;

export interface QueueWorkersOptions {
  run: JobRunnerFn;
  concurrency?: { documents: number; extras: number };
  globalLimits?: GlobalConcurrencyLimits;
  stalledIntervalMs?: number;
}

export interface QueueWorkersHandle {
  documents: Worker<JobPayload>;
  extras: Worker<JobPayload>;
  ensureGlobalConcurrency: () => Promise<void>;
  /** Stops fetching new jobs and waits until active ones finish without closing connections. */
  drain: () => Promise<void>;
  /** Aborts the AbortSignal passed to every active job processor. */
  cancelAll: (reason?: string) => void;
  close: (force?: boolean) => Promise<void>;
}

function createWorkerConnection(): Redis {
  return new Redis(env.REDIS_URL, {
    lazyConnect: true,
    // BullMQ requires null for blocking worker connections; ioredis keeps reconnecting on outages.
    maxRetriesPerRequest: null,
    retryStrategy: (times) => Math.min(times * 200, MAX_RETRY_DELAY_MS),
  });
}

function attachOutageLogging(
  worker: Worker<JobPayload>,
  baseClient: Redis,
  queueName: QueueName,
  onReady: () => void,
): void {
  let unavailable = false;
  const logOutage = (err: unknown) => {
    if (unavailable) {
      return;
    }
    unavailable = true;
    logger.warn(
      { queue: queueName, ...extractSafeRedisError(err) },
      "Worker Valkey connection unavailable; reconnecting",
    );
  };

  baseClient.on("error", logOutage);
  worker.on("error", logOutage);
  worker.on("ready", () => {
    if (unavailable) {
      unavailable = false;
      logger.info({ queue: queueName }, "Worker Valkey connection restored");
    }
    onReady();
  });
}

function createQueueWorker(
  queueName: QueueName,
  concurrency: number,
  stalledIntervalMs: number,
  run: JobRunnerFn,
  onReady: () => void,
): { worker: Worker<JobPayload>; baseClient: Redis } {
  const baseClient = createWorkerConnection();
  // BullMQ inspects processor.length >= 3 to decide whether to pass an AbortSignal.
  const processor = async (
    job: BullJob<JobPayload>,
    _token: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    await run(job.data.jobId, signal);
  };

  /*
   * BullMQ's lock (60 s, renewed every 20 s) and stalled check (every 30 s) handle fast message
   * redelivery if a worker dies or stops talking to Valkey. Our Postgres lease (60 s, renewed
   * every 20 s) remains the authority: a worker that picks up a stalled message can run only if
   * claimJob wins in Postgres, and a frozen worker that wakes up cannot write because commitJob
   * verifies leaseToken under a row lock. If BullMQ drops a stalled message or Valkey is wiped,
   * Postgres keeps the attempt count and the dispatcher re-enqueues the row every 15 s.
   */
  const worker = new Worker<JobPayload>(queueName, processor, {
    connection: baseClient,
    prefix: QUEUE_PREFIX,
    concurrency,
    lockDuration: WORKER_LOCK_DURATION_MS,
    lockRenewTime: WORKER_LOCK_RENEW_MS,
    stalledInterval: stalledIntervalMs,
    maxStalledCount: 1,
    skipVersionCheck: true,
    removeOnComplete: { count: 0 },
    removeOnFail: { count: 0 },
  });

  attachOutageLogging(worker, baseClient, queueName, onReady);
  return { worker, baseClient };
}

export async function startQueueWorkers(
  options: QueueWorkersOptions,
): Promise<QueueWorkersHandle> {
  const concurrency = options.concurrency ?? {
    documents: env.WORKER_DOCUMENTS,
    extras: env.WORKER_EXTRAS,
  };
  const globalLimits = options.globalLimits ?? {
    documents: env.MAX_ACTIVE_DOCUMENTS,
    extras: env.MAX_ACTIVE_EXTRAS,
  };
  const stalledIntervalMs = options.stalledIntervalMs ?? WORKER_STALLED_INTERVAL_MS;

  const restoreLimits = () => ensureGlobalConcurrency(globalLimits);
  await restoreLimits();

  const docs = createQueueWorker(
    DOCUMENTS_QUEUE,
    concurrency.documents,
    stalledIntervalMs,
    options.run,
    () => void restoreLimits(),
  );
  const extras = createQueueWorker(
    EXTRAS_QUEUE,
    concurrency.extras,
    stalledIntervalMs,
    options.run,
    () => void restoreLimits(),
  );

  return {
    documents: docs.worker,
    extras: extras.worker,
    ensureGlobalConcurrency: restoreLimits,
    async drain() {
      await Promise.all([docs.worker.pause(false), extras.worker.pause(false)]);
    },
    cancelAll(reason?: string) {
      docs.worker.cancelAllJobs(reason);
      extras.worker.cancelAllJobs(reason);
    },
    async close(force = false) {
      await Promise.allSettled([docs.worker.close(force), extras.worker.close(force)]);
      docs.baseClient.disconnect();
      extras.baseClient.disconnect();
    },
  };
}
