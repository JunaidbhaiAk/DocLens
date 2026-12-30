import { Prisma } from "@prisma/client";
import { STREAM_STALE_MS } from "../chat/streamConstants.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { removeFileIfExists, removeFiles } from "../lib/storage.js";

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
  where: { documentId?: string | { in: string[] }; versionId?: string },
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
      verification: Prisma.DbNull,
      // The Find all receipt holds document ids and item counts derived from the deleted source.
      coverage: Prisma.DbNull,
    },
  });

  await tx.messageCitation.updateMany({
    where: { id: { in: matching.map((c) => c.id) } },
    data: {
      quote: null,
      supportingText: null,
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

// A Find all receipt names the documents it read, also on replies that have no citation rows
// (a not-found list, or items that came from other documents), so it is cleared by document id.
async function scrubDerivedCopiesInTx(tx: Prisma.TransactionClient, docIds: string[]): Promise<void> {
  const owners = await tx.document.findMany({
    where: { id: { in: docIds } },
    select: { id: true, userId: true },
  });
  const idsByUser = new Map<string, string[]>();
  for (const doc of owners) {
    idsByUser.set(doc.userId, [...(idsByUser.get(doc.userId) ?? []), doc.id]);
  }
  await removeAnswerCopiesInTx(tx, [...idsByUser.keys()]);
  for (const [userId, ids] of idsByUser) {
    await tx.$executeRaw`
      UPDATE "Message"
      SET "coverage" = NULL
      WHERE "userId" = ${userId}::uuid
        AND "coverage" IS NOT NULL
        AND "coverage"->'documentIds' ?| ${ids}::text[]
    `;
  }
}

// A finished answer keeps a second copy with its quotes for replay. The saved message is the lasting
// one, so all of the user's copies go, with any left by a crash. A running answer cleans up itself.
async function removeAnswerCopiesInTx(
  tx: Prisma.TransactionClient,
  userIds: string[],
): Promise<void> {
  await tx.answerStream.deleteMany({
    where: {
      userId: { in: userIds },
      OR: [
        { status: { not: "RUNNING" } },
        { heartbeatAt: { lt: new Date(Date.now() - STREAM_STALE_MS) } },
      ],
    },
  });
}

export async function deleteDocumentsInTx(
  tx: Prisma.TransactionClient,
  docIds: string[],
): Promise<void> {
  if (docIds.length === 0) {
    return;
  }
  // Before the citations, the order a version swap locks them in: otherwise the two can deadlock.
  await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ANY(${docIds}::uuid[]) ORDER BY "id" FOR UPDATE`;
  await redactCitationsInTx(tx, { documentId: { in: docIds } });
  await scrubDerivedCopiesInTx(tx, docIds);
  await tx.document.updateMany({
    where: { id: { in: docIds } },
    data: { currentVersionId: null },
  });
  await tx.document.deleteMany({ where: { id: { in: docIds } } });
}

export async function deleteOwnedDocuments(
  docs: Array<{ id: string; versions: Array<{ storageKey: string }> }>,
): Promise<void> {
  if (docs.length === 0) {
    return;
  }
  const docIds = docs.map((d) => d.id);
  const storageKeys = docs.flatMap((d) => d.versions.map((v) => v.storageKey));

  await prisma.$transaction(async (tx) => {
    await deleteDocumentsInTx(tx, docIds);
  });

  await removeFiles(storageKeys);
}

export async function deleteOwnedDocument(
  doc: { id: string; versions: Array<{ storageKey: string }> },
): Promise<void> {
  await deleteOwnedDocuments([doc]);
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
    const { userId } = await tx.documentVersion.delete({
      where: { id: target.id },
      select: { userId: true },
    });
    await removeAnswerCopiesInTx(tx, [userId]);
  });

  await removeFileIfExists(target.storageKey);
}
