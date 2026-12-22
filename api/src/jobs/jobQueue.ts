import { executeKeyDatesForVersion } from "../dates/keyDates.job.js";
import { executeChangeSummaryRetry } from "../documents/versionChanges.service.js";
import {
  executeWatchOutsForVersion,
  markWatchOutsUnavailableIfNull,
} from "../documents/watchOuts.service.js";
import { executeEmbedBackfill } from "../ingestion/embedBackfill.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  computeBackoffDelayMs,
  isRetryableAsyncError,
  isTerminalQuotaError,
  MAX_BACKGROUND_ATTEMPTS,
} from "../lib/retryPolicy.js";
export { enqueueJob, findLatestJob, type JobDto, toJobDto } from "./jobStore.js";

export async function executeJob(jobId: string): Promise<void> {
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job || job.status === "COMPLETED") {
    return;
  }

  let attempts = job.attempts;
  if (job.status === "QUEUED") {
    await prisma.job.updateMany({
      where: { id: job.id, status: "QUEUED" },
      data: { status: "RUNNING", attempts: { increment: 1 }, runAfter: null },
    });
    attempts += 1;
  }

  try {
    if (job.type === "WATCH_OUTS") {
      await executeWatchOutsForVersion(job.userId, job.targetId);
    } else if (job.type === "KEY_DATES") {
      await executeKeyDatesForVersion(job.userId, job.targetId);
    } else if (job.type === "EMBED_BACKFILL") {
      await executeEmbedBackfill(job.userId, job.targetId);
    } else {
      await executeChangeSummaryRetry(job.userId, job.targetId);
    }

    await prisma.job.updateMany({
      where: { id: job.id },
      data: {
        status: "COMPLETED",
        runAfter: null,
        errorCode: null,
      },
    });
  } catch (err) {
    const dailyQuota = isTerminalQuotaError(err);
    const permanentAppError =
      err instanceof AppError &&
      err.code !== "AI_UNAVAILABLE" &&
      err.code !== "EMBEDDING_FAILED" &&
      err.statusCode !== 429 &&
      err.statusCode < 500;

    if (
      !dailyQuota &&
      !permanentAppError &&
      attempts < MAX_BACKGROUND_ATTEMPTS &&
      isRetryableAsyncError(err)
    ) {
      const delayMs = computeBackoffDelayMs(attempts, err);
      await prisma.job.updateMany({
        where: { id: job.id },
        data: {
          status: "QUEUED",
          runAfter: new Date(Date.now() + delayMs),
          errorCode: null,
        },
      });
      logger.warn(
        { jobId: job.id, type: job.type, targetId: job.targetId, attempts, delayMs },
        "Background job transient failure; scheduled retry",
      );
      return;
    }

    const errorCode = dailyQuota
      ? "AI_QUOTA_EXCEEDED"
      : err instanceof AppError
        ? err.code
        : "AI_UNAVAILABLE";

    if (job.type === "WATCH_OUTS") {
      await markWatchOutsUnavailableIfNull(job.userId, job.targetId).catch(() => undefined);
    }

    await prisma.job.updateMany({
      where: { id: job.id },
      data: {
        status: "FAILED",
        runAfter: null,
        errorCode,
      },
    });

    logger.warn(
      {
        jobId: job.id,
        type: job.type,
        targetId: job.targetId,
        errorCode,
        errName: err instanceof Error ? err.name : "UnknownError",
      },
      "Background job failed",
    );
  }
}
