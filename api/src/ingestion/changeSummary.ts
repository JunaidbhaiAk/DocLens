import { Prisma } from "@prisma/client";
import { getVersionChunksForDiff } from "../chat/retrieval.js";
import { summarizeVersionChanges } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import type { ChunkOutput } from "./chunker.js";
import {
  computeVersionDiff,
  type DiffCandidate,
  verifyGeneratedChanges,
} from "./versionDiff.js";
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

export interface BuiltChangeSummary {
  fromVersionId: string;
  toVersionId: string;
  documentId: string;
  userId: string;
  status: "READY" | "UNAVAILABLE";
  totalChanges: number;
  mostlyChanged: boolean;
  changes: Prisma.InputJsonValue;
  pendingDiffs: Prisma.InputJsonValue | typeof Prisma.DbNull;
}

/** The AI part only; the result is written later, together with the swap. */
export async function buildVersionChangeSummary(
  prepared: PreparedVersionDiff,
): Promise<BuiltChangeSummary> {
  const { candidates, mostlyChanged, oldCorpus, newCorpus, ...ids } = prepared;
  const ready = { ...ids, status: "READY" as const, pendingDiffs: Prisma.DbNull };
  if (candidates.length === 0) {
    return { ...ready, totalChanges: 0, mostlyChanged: false, changes: [] };
  }
  try {
    const aiTitles = await summarizeVersionChanges(candidates);
    const verified = verifyGeneratedChanges(candidates, aiTitles, oldCorpus, newCorpus);
    return {
      ...ready,
      totalChanges: verified.length,
      mostlyChanged,
      changes: verified as unknown as Prisma.InputJsonValue,
    };
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn(
      { documentId: ids.documentId, toVersionId: ids.toVersionId, errName },
      "Change summary AI call failed; storing unavailable summary",
    );
    const pending: StoredPendingDiffs = { oldCorpus, newCorpus, mostlyChanged, candidates };
    return {
      ...ids,
      status: "UNAVAILABLE",
      totalChanges: 0,
      mostlyChanged,
      changes: [],
      pendingDiffs: pending as unknown as Prisma.InputJsonValue,
    };
  }
}

export async function saveVersionChangeSummary(
  tx: Prisma.TransactionClient,
  summary: BuiltChangeSummary,
): Promise<void> {
  const from = await tx.documentVersion.findFirst({
    where: { id: summary.fromVersionId, userId: summary.userId },
    select: { id: true },
  });
  if (!from) return;
  const { status, totalChanges, mostlyChanged, changes, pendingDiffs } = summary;
  const result = { status, totalChanges, mostlyChanged, changes, pendingDiffs };
  await tx.versionChangeSummary.upsert({
    where: { toVersionId: summary.toVersionId },
    create: summary,
    update: result,
  });
}
