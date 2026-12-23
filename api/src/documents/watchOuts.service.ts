import type { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { loadParsedText } from "../ingestion/parsedText.js";
import { parseStoredWatchOuts } from "../ingestion/watchOuts.js";
import { generateDocumentWatchOuts } from "../ingestion/watchOutsGenerate.js";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { enqueueJob, type JobDto } from "../jobs/jobStore.js";
import { prisma } from "../lib/prisma.js";
import { getReadyCurrentVersionId } from "./readyVersion.js";

export async function requestDocumentWatchOutsGeneration(
  userId: string,
  documentId: string,
): Promise<JobDto> {
  const versionId = await getReadyCurrentVersionId(userId, documentId);
  const { job } = await enqueueJob(userId, "WATCH_OUTS", versionId);
  return job;
}

export async function executeWatchOutsForVersion(job: ClaimedJob): Promise<JobOutcome> {
  const { userId, targetId: versionId } = job;
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, userId, status: "READY" },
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

  const [saved, chunks, previousVersion] = await Promise.all([
    loadParsedText(userId, version.id),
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
    versionNumber: version.versionNumber,
    title: version.document.title,
    pages: saved?.complete ? saved.document.pages : undefined,
    chunks,
    previousWatchOuts: parseStoredWatchOuts(previousVersion?.watchOuts),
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
