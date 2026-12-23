import { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import type { ChunkOutput } from "./chunker.js";
import { computeVersionDiff, type DiffCandidate } from "./versionDiff.js";
import type { DiffChunkInput } from "./versionDiffExtract.js";

export interface StoredPendingDiffs {
  oldCorpus: string;
  newCorpus: string;
  mostlyChanged: boolean;
  candidates: DiffCandidate[];
}

export interface PreparedVersionDiff {
  fromVersionId: string;
  toVersionId: string;
  documentId: string;
  userId: string;
  candidates: DiffCandidate[];
  mostlyChanged: boolean;
  oldCorpus: string;
  newCorpus: string;
}

export async function prepareVersionDiff(params: {
  fromVersionId: string | null;
  toVersionId: string;
  documentId: string;
  userId: string;
  newChunks: ChunkOutput[];
}): Promise<PreparedVersionDiff | null> {
  if (!params.fromVersionId || params.fromVersionId === params.toVersionId) {
    return null;
  }

  const oldChunks = await getVersionChunksForDiff(params.userId, params.fromVersionId);

  if (oldChunks.length === 0) {
    return null;
  }

  const normalizedOld: DiffChunkInput[] = oldChunks.map((c) => ({
    kind: c.kind,
    content: c.content,
    sectionPath: c.sectionPath,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    chunkIndex: c.chunkIndex,
  }));

  const normalizedNew: DiffChunkInput[] = params.newChunks.map((c) => ({
    kind: c.kind,
    content: c.content,
    sectionPath: c.sectionPath,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    chunkIndex: c.chunkIndex,
  }));

  const { candidates, mostlyChanged } = computeVersionDiff(normalizedOld, normalizedNew);
  const oldCorpus = normalizedOld.map((c) => c.content).join("\n\n");
  const newCorpus = normalizedNew.map((c) => c.content).join("\n\n");

  return {
    fromVersionId: params.fromVersionId,
    toVersionId: params.toVersionId,
    documentId: params.documentId,
    userId: params.userId,
    candidates,
    mostlyChanged,
    oldCorpus,
    newCorpus,
  };
}

/**
 * Written with the swap. With candidates the row stays PENDING until the CHANGE_SUMMARY job has had
 * the AI describe them; the result says whether that job is needed.
 */
export async function saveChangeSummary(
  tx: Prisma.TransactionClient,
  prepared: PreparedVersionDiff,
): Promise<boolean> {
  const { candidates, mostlyChanged, oldCorpus, newCorpus, ...ids } = prepared;
  const from = await tx.documentVersion.findFirst({
    where: { id: ids.fromVersionId, userId: ids.userId },
    select: { id: true },
  });
  if (!from) return false;
  const pending = candidates.length > 0;
  const stored: StoredPendingDiffs = { oldCorpus, newCorpus, mostlyChanged, candidates };
  const result = {
    status: pending ? "PENDING" : "READY",
    totalChanges: 0,
    mostlyChanged: pending && mostlyChanged,
    changes: [],
    pendingDiffs: pending ? (stored as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
  };
  await tx.versionChangeSummary.upsert({
    where: { toVersionId: ids.toVersionId },
    create: { ...ids, ...result },
    update: result,
  });
  return pending;
}
