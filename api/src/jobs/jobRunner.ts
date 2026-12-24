import type { Job, JobType, Prisma } from "@prisma/client";
import { executeKeyDatesForVersion } from "../dates/keyDates.job.js";
import { executeOverviewForVersion } from "../documents/overview.service.js";
import {
  executeChangeSummary,
  markChangeSummaryUnavailable,
} from "../documents/versionChanges.service.js";
import {
  executeWatchOutsForVersion,
  markWatchOutsUnavailableIfNull,
} from "../documents/watchOuts.service.js";
import { executeEmbedBackfill } from "../ingestion/embedBackfill.js";
import { processVersionJob } from "../ingestion/pipeline.js";
import { IngestionError } from "../ingestion/types.js";
import { failVersion, requeueVersion } from "../ingestion/versionWrites.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import {
  computeBackoffDelayMs,
  isRetryableAsyncError,
  isTerminalQuotaError,
  MAX_BACKGROUND_ATTEMPTS,
} from "../lib/retryPolicy.js";
import { getStorageKey, removeFileIfExists } from "../lib/storage.js";
import {
  type ClaimedJob,
  claimJob,
  commitJob,
  failJob,
  JOB_LEASE,
  LeaseLostError,
  renewLease,
  requeueJob,
} from "./jobLease.js";
import { notifyJob } from "./queue.js";

export type FollowUpJob = Pick<Job, "id" | "type" | "runAfter">;

/** What a handler leaves to be written in the transaction that completes the job. */
export interface JobOutcome {
  write: (tx: Prisma.TransactionClient) => Promise<FollowUpJob[]>;
  committed?: () => void;
}

export const NOTHING_TO_WRITE: JobOutcome = { write: async () => [] };

type Handler = (job: ClaimedJob, signal: AbortSignal) => Promise<JobOutcome>;

const HANDLERS: Record<JobType, Handler> = {
  PROCESS_VERSION: processVersionJob,
  OVERVIEW: executeOverviewForVersion,
  WATCH_OUTS: executeWatchOutsForVersion,
  KEY_DATES: executeKeyDatesForVersion,
  CHANGE_SUMMARY: executeChangeSummary,
  EMBED_BACKFILL: executeEmbedBackfill,
};

// VISION_UNAVAILABLE: scanned pages failed on both providers; the parser raises it before the
// last attempt (a later one often succeeds) and on the last one only when nothing else was read.
const RETRYABLE_INGESTION_CODES = new Set(["EMBEDDING_FAILED", "AI_UNAVAILABLE", "VISION_UNAVAILABLE"]);
/** Our own services being down is not the job's fault: these waits use up no attempts. */
const OWN_OUTAGE_CODES = new Set(["STORAGE_UNAVAILABLE", "SCANNER_UNAVAILABLE"]);
const OUTAGE_DELAYS_MS = { first: 60_000, second: 120_000, later: 300_000 };
/** Waited longer than this, the outage is past its second delay. */
const OUTAGE_LATER_AFTER_MS = 150_000;
const OUTAGE_GIVE_UP_MS = 24 * 60 * 60 * 1000;

interface Failure {
  code: string;
  message: string;
}

function describeFailure(job: ClaimedJob, err: unknown): Failure {
  if (isTerminalQuotaError(err)) {
    return { code: "AI_QUOTA_EXCEEDED", message: "AI service daily limit reached. Please try again later." };
  }
  if (job.type !== "PROCESS_VERSION") {
    return { code: err instanceof AppError ? err.code : "AI_UNAVAILABLE", message: "" };
  }
  if (err instanceof IngestionError) {
    return { code: err.code, message: err.message };
  }
  return { code: "INGESTION_FAILED", message: "Document processing failed. Please try again." };
}

function outageDelayMs(waitingSince: Date | null): number {
  if (!waitingSince) return OUTAGE_DELAYS_MS.first;
  const waited = Date.now() - waitingSince.getTime();
  return waited < OUTAGE_LATER_AFTER_MS ? OUTAGE_DELAYS_MS.second : OUTAGE_DELAYS_MS.later;
}

/** null: the job fails now. */
function retryPlan(job: ClaimedJob, err: unknown): { delayMs: number; ownOutage: boolean } | null {
  if (err instanceof AppError && OWN_OUTAGE_CODES.has(err.code)) {
    // Past a day it fails outright: an ordinary retry would reset waitingSince and start over.
    const expired = job.waitingSince && Date.now() - job.waitingSince.getTime() >= OUTAGE_GIVE_UP_MS;
    return expired ? null : { delayMs: outageDelayMs(job.waitingSince), ownOutage: true };
  }
  const retryable =
    err instanceof IngestionError
      ? RETRYABLE_INGESTION_CODES.has(err.code)
      : isRetryableAsyncError(err);
  if (isTerminalQuotaError(err) || job.attempts >= MAX_BACKGROUND_ATTEMPTS || !retryable) {
    return null;
  }
  return { delayMs: computeBackoffDelayMs(job.attempts, err), ownOutage: false };
}

async function fail(job: ClaimedJob, failure: Failure): Promise<void> {
  await failJob(job, failure.code, async (tx) => {
    if (job.type === "PROCESS_VERSION") await failVersion(tx, job, failure.code, failure.message);
    if (job.type === "WATCH_OUTS") await markWatchOutsUnavailableIfNull(tx, job.userId, job.targetId);
    if (job.type === "CHANGE_SUMMARY") await markChangeSummaryUnavailable(tx, job.userId, job.targetId);
  });
  // After the commit: from then on the hourly sweep finishes a removal that fails here.
  if (failure.code === "FILE_INFECTED") {
    await removeFileIfExists(getStorageKey(job.userId, job.targetId));
  }
  logger.warn(
    { jobId: job.id, type: job.type, targetId: job.targetId, errorCode: failure.code },
    "Background job failed",
  );
}

async function settleFailure(job: ClaimedJob, err: unknown): Promise<void> {
  const plan = retryPlan(job, err);
  if (!plan) {
    await fail(job, describeFailure(job, err));
    return;
  }
  const queued = await requeueJob(job, plan, async (tx, runAfter) => {
    if (job.type === "PROCESS_VERSION") await requeueVersion(tx, job, runAfter);
  });
  await notifyJob(queued);
  logger.warn(
    { jobId: job.id, type: job.type, targetId: job.targetId, attempts: job.attempts, ...plan },
    "Background job transient failure; scheduled retry",
  );
}

/** Renews the lease while the job runs; the signal aborts once this worker must stop. */
function holdLease(job: ClaimedJob, outer?: AbortSignal) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    outer?.removeEventListener("abort", abandon);
  };
  const abandon = () => {
    stop();
    controller.abort();
  };
  timer = setInterval(() => {
    renewLease(job).then(
      (held) => {
        if (!held) abandon();
      },
      // Postgres not answering is not a lost lease: the next tick tries again.
      () => logger.warn({ jobId: job.id }, "Could not renew the job lease"),
    );
  }, JOB_LEASE.renewEveryMs);
  outer?.addEventListener("abort", abandon, { once: true });
  if (outer?.aborted) abandon();
  return { signal: controller.signal, stop };
}

async function execute(job: ClaimedJob, signal: AbortSignal): Promise<void> {
  if (job.attempts > MAX_BACKGROUND_ATTEMPTS) {
    // Every earlier run ended without settling: the job takes its workers down.
    await fail(job, {
      code: "INTERRUPTED",
      message: "Processing was interrupted repeatedly. Please upload again.",
    });
    return;
  }
  const outcome = await HANDLERS[job.type](job, signal);
  signal.throwIfAborted();
  const followUps = await commitJob(job, outcome.write, { complete: true });
  await Promise.all(followUps.map((next) => notifyJob(next)));
  outcome.committed?.();
}

function errName(err: unknown): string {
  return err instanceof Error ? err.name : "UnknownError";
}

/**
 * Claims, runs and settles one job. Never throws. A run that was aborted or lost its lease writes
 * nothing: the job is taken over once the lease ends.
 */
export async function runJob(
  jobId: string,
  options: { ignoreRunAfter?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  if (options.signal?.aborted) return;
  try {
    const job = await claimJob(jobId, { ignoreRunAfter: options.ignoreRunAfter });
    if (!job) return;
    const lease = holdLease(job, options.signal);
    try {
      await execute(job, lease.signal);
    } catch (err) {
      if (err instanceof LeaseLostError || lease.signal.aborted) return;
      await settleFailure(job, err);
    } finally {
      lease.stop();
    }
  } catch (err) {
    // Claiming or settling failed. The job row is unchanged, so it is picked up again.
    if (!(err instanceof LeaseLostError)) {
      logger.error({ jobId, errName: errName(err) }, "Could not run the job");
    }
  }
}
