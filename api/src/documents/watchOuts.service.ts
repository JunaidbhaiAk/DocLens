import type { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { parseStoredWatchOuts } from "../ingestion/watchOuts.js";
import { generateDocumentWatchOuts } from "../ingestion/watchOutsGenerate.js";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { enqueueJob, type JobDto } from "../jobs/jobStore.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";

export async function requestDocumentWatchOutsGeneration(
  userId: string,
  documentId: string,
): Promise<JobDto> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      id: true,
      currentVersionId: true,
      currentVersion: {
        select: {
          id: true,
          status: true,
        },
      },
    },
  });

  if (!doc) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }

  if (!doc.currentVersionId || !doc.currentVersion || doc.currentVersion.status !== "READY") {
    throw new AppError(400, "VERSION_NOT_READY", "Document is not ready yet.");
  }

  const { job } = await enqueueJob(userId, "WATCH_OUTS", doc.currentVersion.id);
  return job;
}

export async function executeWatchOutsForVersion(job: ClaimedJob): Promise<JobOutcome> {
  const { userId, targetId: versionId } = job;
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, userId },
    select: {
      id: true,
      documentId: true,
      versionNumber: true,
      document: { select: { title: true } },
    },
  });

  if (!version) {
    return NOTHING_TO_WRITE;
  }

  const [chunks, previousVersion] = await Promise.all([
    getVersionChunksForDiff(userId, version.id),
    prisma.documentVersion.findFirst({
      where: {
        userId,
        documentId: version.documentId,
        versionNumber: { lt: version.versionNumber },
        status: { in: ["READY", "SUPERSEDED"] },
      },
      orderBy: { versionNumber: "desc" },
      select: { watchOuts: true },
    }),
  ]);

  const watchOuts = await generateDocumentWatchOuts({
    documentId: version.documentId,
    versionId: version.id,
    versionNumber: version.versionNumber,
    title: version.document.title,
    chunks,
    previousWatchOuts: parseStoredWatchOuts(previousVersion?.watchOuts),
    throwOnFailure: true,
  });

  return {
    write: async (tx) => {
      await tx.documentVersion.updateMany({
        where: { id: version.id, userId },
        data: { watchOuts: watchOuts as unknown as Prisma.InputJsonValue },
      });
      return [];
    },
  };
}

export async function markWatchOutsUnavailableIfNull(
  tx: Prisma.TransactionClient,
  userId: string,
  versionId: string,
): Promise<void> {
  const version = await tx.documentVersion.findFirst({
    where: { id: versionId, userId },
    select: { id: true, versionNumber: true, watchOuts: true },
  });
  if (!version || version.watchOuts !== null) {
    return;
  }
  await tx.documentVersion.updateMany({
    where: { id: version.id, userId },
    data: {
      watchOuts: {
        status: "UNAVAILABLE",
        items: [],
        totalFound: 0,
        cappedAtPages: null,
        versionNumber: version.versionNumber,
        generatedAt: new Date().toISOString(),
      } as unknown as Prisma.InputJsonValue,
    },
  });
}
