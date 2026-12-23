import { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { buildWatchOutInputFromChunks } from "../ingestion/watchOuts.js";
import { extractKeyDates } from "../lib/llm.js";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { verifyKeyDates, type VerifiedKeyDate } from "./verifyKeyDates.js";

function toDayOnly(date: string): Date {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
}

/** Replaces the version's rows, unless it was deleted or replaced while the model was reading. */
async function saveKeyDates(
  tx: Prisma.TransactionClient,
  version: { id: string; documentId: string; userId: string },
  items: VerifiedKeyDate[],
  capped: boolean,
): Promise<boolean> {
  // The row lock makes this wait for a version swap or deletion, then see its result.
  const current = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "Document" WHERE "id" = ${version.documentId}::uuid AND "userId" = ${version.userId}::uuid AND "currentVersionId" = ${version.id}::uuid FOR UPDATE`,
  );
  if (current.length === 0) return false;

  await tx.keyDate.deleteMany({ where: { userId: version.userId, versionId: version.id } });
  await tx.keyDate.createMany({
    data: items.map((item) => ({
      ...item,
      date: item.date ? toDayOnly(item.date) : null,
      userId: version.userId,
      documentId: version.documentId,
      versionId: version.id,
    })),
  });
  await tx.documentVersion.updateMany({
    where: { id: version.id, userId: version.userId },
    data: { keyDatesScannedAt: new Date(), keyDatesCapped: capped },
  });
  return true;
}

export async function executeKeyDatesForVersion(job: ClaimedJob): Promise<JobOutcome> {
  const startedAt = Date.now();
  const { userId, targetId: versionId } = job;
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, userId, status: "READY", currentFor: { isNot: null } },
    select: { id: true, userId: true, documentId: true, document: { select: { title: true } } },
  });
  if (!version) return NOTHING_TO_WRITE;

  const chunks = await getVersionChunksForDiff(userId, version.id);
  const { body, units, truncated } = buildWatchOutInputFromChunks(chunks);
  const candidates = body.trim() ? await extractKeyDates({ title: version.document.title, body }) : [];
  const { items, capped } = verifyKeyDates(candidates, units);
  let saved = false;

  return {
    write: async (tx) => {
      saved = await saveKeyDates(tx, version, items, capped || truncated);
      return [];
    },
    committed: () =>
      logger.info(
        {
          versionId,
          saved,
          candidateCount: candidates.length,
          keptCount: items.length,
          exactCount: items.filter((item) => item.date).length,
          durationMs: Date.now() - startedAt,
        },
        "Key dates scanned",
      ),
  };
}
