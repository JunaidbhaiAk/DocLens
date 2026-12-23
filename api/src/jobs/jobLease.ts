import { randomUUID } from "node:crypto";
import type { Job, JobType, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

/** An object so tests can shorten it. Renewal must run several times within one lease. */
export const JOB_LEASE = { ms: 60_000, renewEveryMs: 20_000 };
/** A queue timer can fire slightly before Postgres' clock agrees that the job is due. */
const DUE_TOLERANCE_MS = 1_000;
const COMMIT_TIMEOUT_MS = 20_000;

export interface ClaimedJob {
  id: string;
  type: JobType;
  userId: string;
  targetId: string;
  /** Counts this run: 1 on the first one. */
  attempts: number;
  waitingSince: Date | null;
  leaseToken: string;
}

/** Another worker holds the job now, or it is gone. Whatever this one computed must be dropped. */
export class LeaseLostError extends Error {
  constructor() {
    super("The job lease was lost");
    this.name = "LeaseLostError";
  }
}

/**
 * Takes a waiting job, or a running one whose worker stopped renewing its lease. One UPDATE, so two
 * workers can never both get it. Times come from Postgres, because the workers' clocks may differ.
 */
export async function claimJob(
  jobId: string,
  options: { ignoreRunAfter?: boolean } = {},
): Promise<ClaimedJob | null> {
  const token = randomUUID();
  const ignoreRunAfter = options.ignoreRunAfter ?? false;
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    UPDATE "Job"
    SET "status" = 'RUNNING',
        "attempts" = "attempts" + 1,
        "runAfter" = NULL,
        "leaseToken" = ${token}::uuid,
        "leaseUntil" = (NOW() AT TIME ZONE 'UTC') + ${JOB_LEASE.ms} * INTERVAL '1 millisecond',
        "updatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE "id" = ${jobId}::uuid
      AND (
        ("status" = 'QUEUED' AND (
          ${ignoreRunAfter}
          OR "runAfter" IS NULL
          OR "runAfter" <= (NOW() AT TIME ZONE 'UTC') + ${DUE_TOLERANCE_MS} * INTERVAL '1 millisecond'
        ))
        OR ("status" = 'RUNNING' AND ("leaseUntil" IS NULL OR "leaseUntil" < (NOW() AT TIME ZONE 'UTC')))
      )
    RETURNING "id", "type"::text AS "type", "userId", "targetId", "attempts", "waitingSince", "leaseToken"
  `;
  return rows[0] ?? null;
}

/** False when the lease is lost: stop working on the job. */
export async function renewLease(job: ClaimedJob): Promise<boolean> {
  const updated = await prisma.$executeRaw`
    UPDATE "Job"
    SET "leaseUntil" = (NOW() AT TIME ZONE 'UTC') + ${JOB_LEASE.ms} * INTERVAL '1 millisecond'
    WHERE "id" = ${job.id}::uuid AND "status" = 'RUNNING' AND "leaseToken" = ${job.leaseToken}::uuid
  `;
  return updated === 1;
}

/**
 * The only way a job writes results. The row lock makes a takeover wait until this transaction ends,
 * and the token check refuses a worker that was replaced. An expired lease nobody took is still valid.
 */
export async function commitJob<T>(
  job: ClaimedJob,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { complete?: boolean } = {},
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const held = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Job"
        WHERE "id" = ${job.id}::uuid AND "status" = 'RUNNING' AND "leaseToken" = ${job.leaseToken}::uuid
        FOR UPDATE
      `;
      if (held.length === 0) {
        throw new LeaseLostError();
      }
      const result = await write(tx);
      if (options.complete) {
        await closeJob(tx, job, { status: "COMPLETED", errorCode: null });
      }
      return result;
    },
    { timeout: COMMIT_TIMEOUT_MS },
  );
}

async function closeJob(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  data: Pick<Prisma.JobUpdateManyMutationInput, "status" | "errorCode">,
): Promise<void> {
  await tx.job.updateMany({
    where: { id: job.id, leaseToken: job.leaseToken },
    data: { ...data, runAfter: null, leaseToken: null, leaseUntil: null, waitingSince: null },
  });
}

type AlsoWrite = (tx: Prisma.TransactionClient) => Promise<void>;
const nothing: AlsoWrite = async () => undefined;

/** `also` runs in the same transaction, for example to show the failure on the document. */
export async function failJob(job: ClaimedJob, errorCode: string, also = nothing): Promise<void> {
  await commitJob(job, async (tx) => {
    await also(tx);
    await closeJob(tx, job, { status: "FAILED", errorCode });
  });
}

/**
 * Puts the job back for later. With `ownOutage` the run does not count as an attempt, and
 * `waitingSince` keeps the time of the first such failure.
 */
export async function requeueJob(
  job: ClaimedJob,
  options: { delayMs: number; ownOutage?: boolean },
  also: (tx: Prisma.TransactionClient, runAfter: Date) => Promise<void> = async () => undefined,
): Promise<Pick<Job, "id" | "type" | "runAfter">> {
  const runAfter = new Date(Date.now() + options.delayMs);
  await commitJob(job, async (tx) => {
    await also(tx, runAfter);
    await tx.job.updateMany({
      where: { id: job.id, leaseToken: job.leaseToken },
      data: {
        status: "QUEUED",
        runAfter,
        errorCode: null,
        leaseToken: null,
        leaseUntil: null,
        attempts: options.ownOutage ? { decrement: 1 } : undefined,
        waitingSince: options.ownOutage ? (job.waitingSince ?? new Date()) : null,
      },
    });
  });
  return { id: job.id, type: job.type, runAfter };
}

/** Jobs that should be in the queue: due ones, and running ones whose worker is gone. */
export async function findJobsToDispatch(limit: number) {
  return prisma.$queryRaw<
    Array<{ id: string; type: JobType; runAfter: Date | null; leaseUntil: Date | null }>
  >`
    SELECT "id", "type"::text AS "type", "runAfter", "leaseUntil"
    FROM "Job"
    WHERE ("status" = 'QUEUED' AND ("runAfter" IS NULL OR "runAfter" <= (NOW() AT TIME ZONE 'UTC')))
       OR ("status" = 'RUNNING' AND ("leaseUntil" IS NULL OR "leaseUntil" < (NOW() AT TIME ZONE 'UTC')))
    ORDER BY "createdAt" ASC
    LIMIT ${limit}
  `;
}
