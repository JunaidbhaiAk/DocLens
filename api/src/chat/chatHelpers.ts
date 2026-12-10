import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

export const NO_DOCS_MESSAGE = "Upload a document first, or wait for it to finish processing.";
export const SCOPED_DELETED_MESSAGE =
  "The documents in this chat were deleted. Pick documents to chat with.";
export const AI_ERROR_MESSAGE = "The AI service is temporarily unavailable. Please try again.";

export interface CitationDto {
  id: string;
  marker: number;
  documentId: string | null;
  versionId: string | null;
  chunkId: string | null;
  documentTitle: string | null;
  versionNumber: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  quote: string | null;
  sourceDeleted: boolean;
  sourceSuperseded: boolean;
  mimeType: string | null;
}

export interface MessageDto {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  notice: string | null;
  createdAt: Date;
  citations: CitationDto[];
}

export const citationSelect = {
  id: true,
  marker: true,
  documentId: true,
  versionId: true,
  chunkId: true,
  documentTitle: true,
  versionNumber: true,
  pageStart: true,
  pageEnd: true,
  sectionPath: true,
  quote: true,
  sourceDeleted: true,
  document: { select: { currentVersionId: true } },
  version: { select: { mimeType: true } },
} satisfies Prisma.MessageCitationSelect;

type CitationRow = Prisma.MessageCitationGetPayload<{ select: typeof citationSelect }>;

export function toCitationDto(row: CitationRow): CitationDto {
  const sourceSuperseded = Boolean(
    !row.sourceDeleted &&
      row.document &&
      row.versionId &&
      row.document.currentVersionId !== row.versionId,
  );
  return {
    id: row.id,
    marker: row.marker,
    documentId: row.documentId,
    versionId: row.versionId,
    chunkId: row.chunkId,
    documentTitle: row.documentTitle,
    versionNumber: row.versionNumber,
    pageStart: row.pageStart,
    pageEnd: row.pageEnd,
    sectionPath: row.sectionPath,
    quote: row.quote,
    sourceDeleted: row.sourceDeleted,
    sourceSuperseded,
    mimeType: row.version?.mimeType ?? null,
  };
}

export async function resolveConversationScope(userId: string, scopeDocumentIds: string[]) {
  if (scopeDocumentIds.length === 0) {
    const readyCount = await prisma.document.count({
      where: { userId, currentVersionId: { not: null } },
    });
    if (readyCount === 0) {
      return { readyIds: [] as string[], emptyReply: NO_DOCS_MESSAGE, notice: null as string | null };
    }
    const processingCount = await prisma.document.count({
      where: {
        userId,
        currentVersionId: null,
        versions: { some: { status: { in: ["QUEUED", "PROCESSING"] } } },
      },
    });
    const notice =
      processingCount > 0
        ? `${processingCount} ${processingCount === 1 ? "document is still processing and wasn't searched." : "documents are still processing and weren't searched."}`
        : null;
    return { readyIds: [] as string[], emptyReply: null, notice };
  }

  const scopedDocs = await prisma.document.findMany({
    where: { userId, id: { in: scopeDocumentIds } },
    select: { id: true, currentVersionId: true },
  });

  if (scopedDocs.length === 0) {
    return {
      readyIds: [] as string[],
      emptyReply: SCOPED_DELETED_MESSAGE,
      notice: null as string | null,
    };
  }

  const readyIds = scopedDocs.filter((d) => d.currentVersionId !== null).map((d) => d.id);
  const unreadyCount = scopedDocs.length - readyIds.length;
  const notice =
    unreadyCount > 0
      ? `${unreadyCount} ${unreadyCount === 1 ? "document is still processing and wasn't searched." : "documents are still processing and weren't searched."}`
      : null;

  if (readyIds.length === 0) {
    return { readyIds, emptyReply: NO_DOCS_MESSAGE, notice };
  }
  return { readyIds, emptyReply: null, notice };
}

export async function saveAssistantReply(params: {
  userId: string;
  conversationId: string;
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "ERROR";
  notice: string | null;
  citations?: Array<{
    marker: number;
    documentId: string;
    versionId: string;
    chunkId: string;
    documentTitle: string;
    versionNumber: number;
    pageStart: number | null;
    pageEnd: number | null;
    sectionPath: string | null;
    quote: string;
  }>;
}) {
  const created = await prisma.message.create({
    data: {
      conversationId: params.conversationId,
      userId: params.userId,
      role: "ASSISTANT",
      content: params.content,
      status: params.status,
      notice: params.notice,
      citations: params.citations?.length
        ? {
            create: params.citations.map((c) => ({
              marker: c.marker,
              documentId: c.documentId,
              versionId: c.versionId,
              chunkId: c.chunkId,
              documentTitle: c.documentTitle,
              versionNumber: c.versionNumber,
              pageStart: c.pageStart,
              pageEnd: c.pageEnd,
              sectionPath: c.sectionPath,
              quote: c.quote,
            })),
          }
        : undefined,
    },
    select: {
      id: true,
      content: true,
      status: true,
      notice: true,
      citations: {
        orderBy: { marker: "asc" },
        select: citationSelect,
      },
    },
  });

  return {
    messageId: created.id,
    content: created.content,
    status: created.status,
    citations: created.citations.map(toCitationDto),
    ...(created.notice ? { notice: created.notice } : {}),
  };
}
