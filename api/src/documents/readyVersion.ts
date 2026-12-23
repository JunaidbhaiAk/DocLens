import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";

/** The live version an on-demand job may run against. */
export async function getReadyCurrentVersionId(userId: string, documentId: string): Promise<string> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: { currentVersion: { select: { id: true, status: true } } },
  });
  if (!doc) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }
  if (doc.currentVersion?.status !== "READY") {
    throw new AppError(400, "VERSION_NOT_READY", "Document is not ready yet.");
  }
  return doc.currentVersion.id;
}
