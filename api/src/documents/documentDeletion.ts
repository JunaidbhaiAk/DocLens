import type { Prisma } from "@prisma/client";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { removeFileIfExists } from "../lib/storage.js";

const REDACTED_MESSAGE = "_This answer was removed because a source document was deleted._";

export async function getCitedCountsByDocument(documentIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (documentIds.length === 0) {
    return counts;
  }
  const rows = await prisma.$queryRaw<Array<{ documentId: string; count: number }>>`
    SELECT "documentId"::text AS "documentId", COUNT(DISTINCT "messageId")::int AS count
    FROM "MessageCitation"
    WHERE "documentId" = ANY(${documentIds}::uuid[])
    GROUP BY "documentId"
  `;
  for (const row of rows) {
    counts.set(row.documentId, row.count);
  }
  return counts;
}

export async function getCitedCountsByVersion(versionIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (versionIds.length === 0) {
    return counts;
  }
  const rows = await prisma.$queryRaw<Array<{ versionId: string; count: number }>>`
    SELECT "versionId"::text AS "versionId", COUNT(DISTINCT "messageId")::int AS count
    FROM "MessageCitation"
    WHERE "versionId" = ANY(${versionIds}::uuid[])
    GROUP BY "versionId"
  `;
  for (const row of rows) {
    counts.set(row.versionId, row.count);
  }
  return counts;
}

async function redactCitationsInTx(
  tx: Prisma.TransactionClient,
  where: { documentId?: string; versionId?: string },
): Promise<void> {
  const matching = await tx.messageCitation.findMany({
    where,
    select: { id: true, messageId: true },
  });
  if (matching.length === 0) {
    return;
  }

  const messageIds = Array.from(new Set(matching.map((c) => c.messageId)));
  await tx.message.updateMany({
    where: { id: { in: messageIds } },
    data: {
      content: REDACTED_MESSAGE,
      status: "REDACTED",
    },
  });

  await tx.messageCitation.updateMany({
    where: { id: { in: matching.map((c) => c.id) } },
    data: {
      quote: null,
      documentTitle: null,
      versionNumber: null,
      pageStart: null,
      pageEnd: null,
      sectionPath: null,
      chunkId: null,
      documentId: null,
      versionId: null,
      sourceDeleted: true,
    },
  });
}

export async function deleteOwnedDocument(
  doc: { id: string; versions: Array<{ storageKey: string }> },
): Promise<void> {
  const storageKeys = doc.versions.map((v) => v.storageKey);

  await prisma.$transaction(async (tx) => {
    await redactCitationsInTx(tx, { documentId: doc.id });
    await tx.document.update({
      where: { id: doc.id },
      data: { currentVersionId: null },
    });
    await tx.document.delete({ where: { id: doc.id } });
  });

  for (const key of storageKeys) {
    await removeFileIfExists(key);
  }
}

export async function deleteOwnedVersion(
  doc: {
    currentVersionId: string | null;
    versions: Array<{ id: string; status: string; storageKey: string }>;
  },
  versionId: string,
): Promise<void> {
  const target = doc.versions.find((v) => v.id === versionId);
  if (!target) {
    throw new AppError(404, "NOT_FOUND", "Document version not found.");
  }

  if (
    target.id === doc.currentVersionId ||
    (target.status !== "SUPERSEDED" && target.status !== "FAILED")
  ) {
    throw new AppError(
      409,
      "VERSION_CANNOT_DELETE",
      "Only superseded or failed versions can be deleted. Delete the document to remove the current version.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await redactCitationsInTx(tx, { versionId: target.id });
    await tx.documentVersion.delete({ where: { id: target.id } });
  });

  await removeFileIfExists(target.storageKey);
}
