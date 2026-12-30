import type { Prisma } from "@prisma/client";
import { verifyOwnedFolder } from "../folders/folders.helpers.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { citationSelect, toCitationDto, type MessageDto } from "./chatHelpers.js";
import { isListQuestion, toCoverageDto } from "./findAll.js";
import type { VerificationSummary } from "./numberCheck.js";
import { buildOutdatedInfoByMessageId, getOutdatedConversationIds } from "./outdatedAnswers.js";

const conversationSelect = {
  id: true,
  title: true,
  folderId: true,
  folder: { select: { name: true } },
  scopeDocumentIds: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ConversationSelect;

type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

function toConversationDto(row: ConversationRow, hasOutdatedAnswers = false) {
  return {
    id: row.id,
    title: row.title,
    folderId: row.folderId,
    folderName: row.folder?.name ?? null,
    scopeDocumentIds: row.scopeDocumentIds,
    hasOutdatedAnswers,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getOwnedConversation(userId: string, conversationId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: conversationSelect,
  });

  if (!conv) {
    throw new AppError(404, "NOT_FOUND", "Conversation not found.");
  }
  return toConversationDto(conv);
}

async function validateOwnedScopeIds(userId: string, scopeIds: string[]): Promise<string[]> {
  const unique = Array.from(new Set(scopeIds));
  if (unique.length === 0) {
    return [];
  }

  const count = await prisma.document.count({
    where: { userId, id: { in: unique } },
  });
  if (count !== unique.length) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }
  return unique;
}

export async function listConversations(userId: string) {
  const rows = await prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: conversationSelect,
  });
  const outdatedIds = await getOutdatedConversationIds(
    userId,
    rows.map((r) => r.id),
  );
  return rows.map((row) => toConversationDto(row, outdatedIds.has(row.id)));
}

export async function createConversation(
  userId: string,
  scopeDocumentIds: string[],
  folderId?: string | null,
) {
  const validScope = await validateOwnedScopeIds(userId, scopeDocumentIds);
  if (folderId) {
    await verifyOwnedFolder(userId, folderId);
  }
  const created = await prisma.conversation.create({
    data: {
      userId,
      folderId: folderId ?? null,
      scopeDocumentIds: validScope,
    },
    select: conversationSelect,
  });
  return toConversationDto(created);
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  input: { title?: string; scopeDocumentIds?: string[]; folderId?: string | null },
) {
  await getOwnedConversation(userId, conversationId);
  const data: Prisma.ConversationUncheckedUpdateInput = {};
  if (input.title !== undefined) {
    data.title = input.title;
  }
  if (input.scopeDocumentIds !== undefined) {
    data.scopeDocumentIds = await validateOwnedScopeIds(userId, input.scopeDocumentIds);
  }
  if (input.folderId !== undefined) {
    if (input.folderId) {
      await verifyOwnedFolder(userId, input.folderId);
    }
    data.folderId = input.folderId;
  }

  const updated = await prisma.conversation.update({
    where: { id: conversationId },
    data,
    select: conversationSelect,
  });
  return toConversationDto(updated);
}

export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await getOwnedConversation(userId, conversationId);
  await prisma.conversation.delete({ where: { id: conversationId } });
}

export async function listMessages(
  userId: string,
  conversationId: string,
): Promise<MessageDto[]> {
  await getOwnedConversation(userId, conversationId);
  const messages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      role: true,
      content: true,
      status: true,
      notice: true,
      verification: true,
      coverage: true,
      reaskedFromMessageId: true,
      reaskedReplies: {
        select: {
          id: true,
          status: true,
          citations: { select: { versionNumber: true } },
        },
      },
      createdAt: true,
      citations: {
        orderBy: { marker: "asc" },
        select: citationSelect,
      },
    },
  });

  const outdatedMap = await buildOutdatedInfoByMessageId(userId, messages);

  let previousQuestion = "";
  return messages.map((m) => {
    const coverage = toCoverageDto(m.coverage);
    // Recomputed from the question that precedes the reply, so the hint survives a reload.
    const listHint =
      m.role === "ASSISTANT" &&
      coverage === null &&
      (m.status === "COMPLETE" || m.status === "NOT_FOUND") &&
      isListQuestion(previousQuestion);
    if (m.role === "USER") {
      previousQuestion = m.content;
    }
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      status: m.status,
      notice: m.notice,
      verification: (m.verification as VerificationSummary | null) ?? null,
      coverage,
      listHint,
      reaskedFromMessageId: m.reaskedFromMessageId,
      outdatedInfo: outdatedMap.get(m.id) ?? null,
      createdAt: m.createdAt,
      citations: m.citations.map(toCitationDto),
    };
  });
}
