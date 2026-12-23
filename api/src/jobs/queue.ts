import type { Job, JobType } from "@prisma/client";
import { env } from "../env.js";
import {
  DOCUMENTS_QUEUE,
  EXTRAS_QUEUE,
  type JobPayload,
  type QueueName,
  withProducer,
} from "./queueProducer.js";

export {
  closeQueues,
  DOCUMENTS_QUEUE,
  extractSafeRedisError,
  EXTRAS_QUEUE,
  type JobPayload,
  QUEUE_PREFIX,
  type QueueName,
} from "./queueProducer.js";

export interface NotifiableJob extends Pick<Job, "id" | "type" | "runAfter"> {
  leaseUntil?: Date | null;
}

export interface GlobalConcurrencyLimits {
  documents: number;
  extras: number;
}

export function queueNameForJobType(type: JobType): QueueName {
  return type === "PROCESS_VERSION" ? DOCUMENTS_QUEUE : EXTRAS_QUEUE;
}

/**
 * Unique per scheduled run so re-queueing a job from inside its active run is not deduplicated,
 * while repeated dispatches of the same due row or expired lease collapse to a no-op.
 */
export function bullJobIdFor(job: Pick<NotifiableJob, "id" | "runAfter" | "leaseUntil">): string {
  if (job.leaseUntil) {
    return `${job.id}-lease-${job.leaseUntil.getTime()}`;
  }
  return `${job.id}-${job.runAfter ? job.runAfter.getTime() : 0}`;
}

function computeDelayMs(job: Pick<NotifiableJob, "runAfter" | "leaseUntil">): number {
  if (job.leaseUntil || !job.runAfter) {
    return 0;
  }
  return Math.max(0, job.runAfter.getTime() - Date.now());
}

/** Sends a job to BullMQ and returns whether Valkey accepted it. Never throws. */
export async function tryNotifyJob(job: NotifiableJob): Promise<boolean> {
  const sent = await withProducer(async (state) => {
    const queue = state.queues[queueNameForJobType(job.type)];
    const payload: JobPayload = { jobId: job.id };
    await queue.add(job.type, payload, {
      jobId: bullJobIdFor(job),
      delay: computeDelayMs(job),
      // Postgres decides retries and keeps the authoritative state.
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    });
    return true;
  });
  return sent === true;
}

/** Best-effort delivery to BullMQ. Never throws; the dispatcher covers missed sends. */
export async function notifyJob(job: NotifiableJob): Promise<void> {
  await tryNotifyJob(job);
}

/**
 * Writes BullMQ's global concurrency caps into Valkey queue metadata. Called on worker startup
 * and from each dispatch pass so a Valkey wipe or restart restores the caps without a restart.
 */
export async function ensureGlobalConcurrency(
  limits: GlobalConcurrencyLimits = {
    documents: env.MAX_ACTIVE_DOCUMENTS,
    extras: env.MAX_ACTIVE_EXTRAS,
  },
): Promise<void> {
  await withProducer(async (state) => {
    await Promise.all([
      state.queues.documents.setGlobalConcurrency(limits.documents),
      state.queues.extras.setGlobalConcurrency(limits.extras),
    ]);
  });
}
