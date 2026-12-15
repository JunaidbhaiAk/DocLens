import type { Job, JobStatus, JobType } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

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

export async function enqueueJob(
  userId: string,
  type: JobType,
  targetId: string,
): Promise<{ job: JobDto; created: boolean }> {
  const lockKey = `${type}:${targetId}`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
    const existing = await tx.job.findFirst({
      where: {
        userId,
        type,
        targetId,
        status: { in: ["QUEUED", "RUNNING"] },
      },
      orderBy: { createdAt: "desc" },
    });
    if (existing) {
      return { job: toJobDto(existing), created: false };
    }

    const row = await tx.job.create({
      data: {
        type,
        userId,
        targetId,
        status: "QUEUED",
      },
    });
    return { job: toJobDto(row), created: true };
  });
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
