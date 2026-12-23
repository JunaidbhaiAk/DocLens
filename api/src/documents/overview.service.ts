import type { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { generateDocumentOverview } from "../ingestion/overview.js";
import { loadParsedText } from "../ingestion/parsedText.js";
import type { ParsedPage } from "../ingestion/types.js";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { enqueueJob, type JobDto } from "../jobs/jobStore.js";
import { prisma } from "../lib/prisma.js";
import { getReadyCurrentVersionId } from "./readyVersion.js";

export async function requestDocumentOverview(userId: string, documentId: string): Promise<JobDto> {
  const versionId = await getReadyCurrentVersionId(userId, documentId);
  const { job } = await enqueueJob(userId, "OVERVIEW", versionId);
  return job;
}

async function versionPages(userId: string, versionId: string): Promise<ParsedPage[]> {
  const saved = await loadParsedText(userId, versionId);
  if (saved?.complete) return saved.document.pages;
  const chunks = await getVersionChunksForDiff(userId, versionId);
  return chunks.map((chunk) => ({ page: chunk.pageStart, markdown: chunk.content }));
}

export async function executeOverviewForVersion(job: ClaimedJob): Promise<JobOutcome> {
  const { userId, targetId: versionId } = job;
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, userId, status: "READY" },
    select: { document: { select: { title: true } } },
  });
  if (!version) return NOTHING_TO_WRITE;

  const overview = await generateDocumentOverview(
    version.document.title,
    await versionPages(userId, versionId),
  );
  if (!overview) return NOTHING_TO_WRITE;

  return {
    write: async (tx) => {
      await tx.documentVersion.updateMany({
        where: { id: versionId, userId },
        data: { overview: overview as unknown as Prisma.InputJsonValue },
      });
      return [];
    },
  };
}
