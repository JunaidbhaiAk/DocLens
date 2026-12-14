import { Prisma } from "@prisma/client";
import {
  isPassageUnchangedInLiveText,
} from "../chat/outdatedAnswers.js";
import { getLiveTextsByVersionIds } from "../chat/retrieval.js";
import type { StoredPendingDiffs } from "../ingestion/changeSummary.js";
import { type VerifiedChangeItem, verifyGeneratedChanges } from "../ingestion/versionDiff.js";
import { AppError } from "../lib/errors.js";
import { summarizeVersionChanges } from "../lib/llm.js";
import { prisma } from "../lib/prisma.js";

export interface AffectedAnswerDto {
  messageId: string;
  conversationId: string;
  chatTitle: string | null;
  question: string;
  askedAt: Date;
  snippet: string;
}

export interface VersionChangesResponseDto {
  summary: {
    id: string;
    documentId: string;
    documentTitle: string;
    fromVersionId: string;
    fromVersionNumber: number;
    toVersionId: string;
    toVersionNumber: number;
    status: "READY" | "UNAVAILABLE";
    totalChanges: number;
    mostlyChanged: boolean;
    changes: VerifiedChangeItem[];
    createdAt: Date;
  };
  answersAffected: {
    changed: AffectedAnswerDto[];
    unchanged: AffectedAnswerDto[];
  };
}

export async function getVersionChangesDetail(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<VersionChangesResponseDto> {
  const summary = await prisma.versionChangeSummary.findFirst({
    where: {
      userId,
      documentId,
      toVersionId: versionId,
    },
    select: {
      id: true,
      documentId: true,
      fromVersionId: true,
      toVersionId: true,
      status: true,
      totalChanges: true,
      mostlyChanged: true,
      changes: true,
      createdAt: true,
      document: { select: { title: true, currentVersionId: true } },
      fromVersion: { select: { versionNumber: true } },
      toVersion: { select: { versionNumber: true } },
    },
  });

  if (!summary) {
    throw new AppError(404, "NOT_FOUND", "Change summary not found.");
  }

  const citingMessages = await prisma.message.findMany({
    where: {
      userId,
      role: "ASSISTANT",
      status: "COMPLETE",
      citations: {
        some: {
          versionId: summary.fromVersionId,
          sourceDeleted: false,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      conversationId: true,
      content: true,
      createdAt: true,
      conversation: { select: { title: true } },
      citations: {
        where: { versionId: summary.fromVersionId, sourceDeleted: false },
        select: { quote: true, supportingText: true },
      },
    },
  });

  const changed: AffectedAnswerDto[] = [];
  const unchanged: AffectedAnswerDto[] = [];

  if (citingMessages.length > 0) {
    const convIds = Array.from(new Set(citingMessages.map((m) => m.conversationId)));
    const [liveTexts, userQuestions] = await Promise.all([
      summary.document.currentVersionId
        ? getLiveTextsByVersionIds(userId, [summary.document.currentVersionId])
        : Promise.resolve(new Map<string, string>()),
      prisma.message.findMany({
        where: { userId, conversationId: { in: convIds }, role: "USER" },
        orderBy: { createdAt: "asc" },
        select: { conversationId: true, content: true, createdAt: true },
      }),
    ]);

    const liveCorpus = summary.document.currentVersionId
      ? (liveTexts.get(summary.document.currentVersionId) ?? "")
      : "";

    for (const msg of citingMessages) {
      const prevQuestion = [...userQuestions]
        .reverse()
        .find((q) => q.conversationId === msg.conversationId && q.createdAt <= msg.createdAt);

      const hasChanged = msg.citations.some(
        (cit) => !isPassageUnchangedInLiveText(cit.supportingText, cit.quote, liveCorpus),
      );

      const item: AffectedAnswerDto = {
        messageId: msg.id,
        conversationId: msg.conversationId,
        chatTitle: msg.conversation.title,
        question: prevQuestion?.content ?? "Follow-up question",
        askedAt: msg.createdAt,
        snippet: msg.content.replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim().slice(0, 140),
      };

      if (hasChanged) {
        changed.push(item);
      } else {
        unchanged.push(item);
      }
    }
  }

  return {
    summary: {
      id: summary.id,
      documentId: summary.documentId,
      documentTitle: summary.document.title,
      fromVersionId: summary.fromVersionId,
      fromVersionNumber: summary.fromVersion.versionNumber,
      toVersionId: summary.toVersionId,
      toVersionNumber: summary.toVersion.versionNumber,
      status: summary.status === "UNAVAILABLE" ? "UNAVAILABLE" : "READY",
      totalChanges: summary.totalChanges,
      mostlyChanged: summary.mostlyChanged,
      changes: Array.isArray(summary.changes) ? (summary.changes as unknown as VerifiedChangeItem[]) : [],
      createdAt: summary.createdAt,
    },
    answersAffected: { changed, unchanged },
  };
}

export async function retryVersionChanges(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<VersionChangesResponseDto> {
  const existing = await prisma.versionChangeSummary.findFirst({
    where: { userId, documentId, toVersionId: versionId },
    select: {
      id: true,
      status: true,
      pendingDiffs: true,
    },
  });

  if (!existing) {
    throw new AppError(404, "NOT_FOUND", "Change summary not found.");
  }

  if (existing.status === "READY") {
    return getVersionChangesDetail(userId, documentId, versionId);
  }

  const pending = existing.pendingDiffs as unknown as StoredPendingDiffs | null;
  if (!pending) {
    throw new AppError(503, "AI_UNAVAILABLE", "Change summary data is unavailable.");
  }

  const aiTitles = await summarizeVersionChanges(pending.candidates);
  const verified = verifyGeneratedChanges(
    pending.candidates,
    aiTitles,
    pending.oldCorpus,
    pending.newCorpus,
  );

  await prisma.versionChangeSummary.update({
    where: { id: existing.id },
    data: {
      status: "READY",
      totalChanges: verified.length,
      mostlyChanged: pending.mostlyChanged,
      changes: verified as unknown as Prisma.InputJsonValue,
      pendingDiffs: Prisma.DbNull,
    },
  });

  return getVersionChangesDetail(userId, documentId, versionId);
}
