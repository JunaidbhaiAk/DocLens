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

export async function buildAndSaveVersionChangeSummary(
  prepared: PreparedVersionDiff,
): Promise<void> {
  const stillExists = await prisma.documentVersion.findFirst({
    where: {
      id: prepared.toVersionId,
      documentId: prepared.documentId,
      userId: prepared.userId,
    },
    select: { id: true },
  });
  if (!stillExists) {
    return;
  }

  const fromStillExists = await prisma.documentVersion.findFirst({
    where: { id: prepared.fromVersionId, userId: prepared.userId },
    select: { id: true },
  });
  if (!fromStillExists) {
    return;
  }

  if (prepared.candidates.length === 0) {
    await prisma.versionChangeSummary.upsert({
      where: { toVersionId: prepared.toVersionId },
      create: {
        documentId: prepared.documentId,
        userId: prepared.userId,
        fromVersionId: prepared.fromVersionId,
        toVersionId: prepared.toVersionId,
        status: "READY",
        totalChanges: 0,
        mostlyChanged: false,
        changes: [],
        pendingDiffs: Prisma.DbNull,
      },
      update: {
        status: "READY",
        totalChanges: 0,
        mostlyChanged: false,
        changes: [],
        pendingDiffs: Prisma.DbNull,
      },
    });
    return;
  }

  try {
    const aiTitles = await summarizeVersionChanges(prepared.candidates);
    const verified = verifyGeneratedChanges(
      prepared.candidates,
      aiTitles,
      prepared.oldCorpus,
      prepared.newCorpus,
    );

    await prisma.versionChangeSummary.upsert({
      where: { toVersionId: prepared.toVersionId },
      create: {
        documentId: prepared.documentId,
        userId: prepared.userId,
        fromVersionId: prepared.fromVersionId,
        toVersionId: prepared.toVersionId,
        status: "READY",
        totalChanges: verified.length,
        mostlyChanged: prepared.mostlyChanged,
        changes: verified as unknown as Prisma.InputJsonValue,
        pendingDiffs: Prisma.DbNull,
      },
      update: {
        status: "READY",
        totalChanges: verified.length,
        mostlyChanged: prepared.mostlyChanged,
        changes: verified as unknown as Prisma.InputJsonValue,
        pendingDiffs: Prisma.DbNull,
      },
    });
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn(
      { documentId: prepared.documentId, toVersionId: prepared.toVersionId, errName },
      "Change summary AI call failed; storing unavailable summary",
    );

    const pending: StoredPendingDiffs = {
      oldCorpus: prepared.oldCorpus,
      newCorpus: prepared.newCorpus,
      mostlyChanged: prepared.mostlyChanged,
      candidates: prepared.candidates,
    };

    await prisma.versionChangeSummary.upsert({
      where: { toVersionId: prepared.toVersionId },
      create: {
        documentId: prepared.documentId,
        userId: prepared.userId,
        fromVersionId: prepared.fromVersionId,
        toVersionId: prepared.toVersionId,
        status: "UNAVAILABLE",
        totalChanges: 0,
        mostlyChanged: prepared.mostlyChanged,
        changes: [],
        pendingDiffs: pending as unknown as Prisma.InputJsonValue,
      },
      update: {
        status: "UNAVAILABLE",
        totalChanges: 0,
        mostlyChanged: prepared.mostlyChanged,
        changes: [],
        pendingDiffs: pending as unknown as Prisma.InputJsonValue,
      },
    });
  }
}
