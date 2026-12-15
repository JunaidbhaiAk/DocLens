import type { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { parseStoredWatchOuts, type DocumentWatchOutsData } from "../ingestion/watchOuts.js";
import { generateDocumentWatchOuts } from "../ingestion/watchOutsGenerate.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";

export async function generateDocumentWatchOutsOnDemand(
  userId: string,
  documentId: string,
): Promise<{ watchOuts: DocumentWatchOutsData }> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      id: true,
      title: true,
      currentVersionId: true,
      currentVersion: {
        select: {
          id: true,
          versionNumber: true,
          status: true,
          watchOuts: true,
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

  const [chunks, previousVersion] = await Promise.all([
    getVersionChunksForDiff(userId, doc.currentVersionId),
    prisma.documentVersion.findFirst({
      where: {
        userId,
        documentId: doc.id,
        versionNumber: { lt: doc.currentVersion.versionNumber },
        status: { in: ["READY", "SUPERSEDED"] },
      },
      orderBy: { versionNumber: "desc" },
      select: { watchOuts: true },
    }),
  ]);

  const watchOuts = await generateDocumentWatchOuts({
    documentId: doc.id,
    versionId: doc.currentVersion.id,
    versionNumber: doc.currentVersion.versionNumber,
    title: doc.title,
    chunks,
    previousWatchOuts: parseStoredWatchOuts(previousVersion?.watchOuts),
    throwOnFailure: true,
  });

  await prisma.documentVersion.updateMany({
    where: { id: doc.currentVersion.id, userId },
    data: { watchOuts: watchOuts as unknown as Prisma.InputJsonValue },
  });

  return { watchOuts };
}
