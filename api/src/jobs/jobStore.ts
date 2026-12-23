import type { Job, JobStatus, JobType } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { notifyJob } from "./queue.js";

export interface JobDto {
  id: string;
  type: JobType;
  targetId: string;
  status: JobStatus;
  attempts: number;
  runAfter: Date | null;
  errorCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toJobDto(row: Job): JobDto {
  return {
    id: row.id,
    type: row.type,
    targetId: row.targetId,
    status: row.status,
    attempts: row.attempts,
    runAfter: row.runAfter,
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Creates the job inside the caller's transaction, so it exists exactly when the caller's rows do.
 * After the commit the caller passes `job` to notifyJob; if that is lost, the dispatcher sends it.
 */
export async function createJobInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  type: JobType,
  targetId: string,
): Promise<{ job: JobDto; created: boolean }> {
  const lockKey = `${type}:${targetId}`;
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
  const existing = await tx.job.findFirst({
    where: { userId, type, targetId, status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    return { job: toJobDto(existing), created: false };
  }
  const row = await tx.job.create({ data: { type, userId, targetId, status: "QUEUED" } });
  return { job: toJobDto(row), created: true };
}

/** Creates the job and sends it to the queue. An active job for the same target is returned as is. */
export async function enqueueJob(
  userId: string,
  type: JobType,
  targetId: string,
): Promise<{ job: JobDto; created: boolean }> {
  const result = await prisma.$transaction((tx) => createJobInTx(tx, userId, type, targetId));
  if (result.created) {
    await notifyJob(result.job);
  }
  return result;
}

export async function findLatestJob(
  userId: string,
  type: JobType,
  targetId: string,
): Promise<JobDto | null> {
  const row = await prisma.job.findFirst({
    where: { userId, type, targetId },
    orderBy: { createdAt: "desc" },
  });
  return row ? toJobDto(row) : null;
}
