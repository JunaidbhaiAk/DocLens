import { Prisma } from "@prisma/client";
import { collectOwnedSubtreeIds } from "../folders/folders.helpers.js";
import { prisma } from "../lib/prisma.js";
import { toCoverageDto, type CoverageDto, type StoredCoverage } from "./findAll.js";
import type { VerificationSummary } from "./numberCheck.js";
import type { OutdatedInfoDto } from "./outdatedAnswers.js";

export const NO_DOCS_MESSAGE = "Upload a document first, or wait for it to finish processing.";
export const EMPTY_FOLDER_MESSAGE =
  "No documents in this folder yet. Upload documents to this folder first.";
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
  supportingText: string | null;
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
  verification: VerificationSummary | null;
  /** Find all receipt (F3); null for normal answers. */
  coverage: CoverageDto | null;
  /** A normal answer to a list-like question: the UI offers "Search every passage". */
  listHint: boolean;
  reaskedFromMessageId: string | null;
  outdatedInfo: OutdatedInfoDto | null;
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
  supportingText: true,
  sourceDeleted: true,
  document: {
    select: {
      id: true,
      title: true,
      currentVersionId: true,
      currentVersion: { select: { versionNumber: true } },
    },
  },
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
    supportingText: row.supportingText,
    sourceDeleted: row.sourceDeleted,
    sourceSuperseded,
    mimeType: row.version?.mimeType ?? null,
  };
}

function countUnreadyNotice(unreadyCount: number): string | null {
  return unreadyCount > 0
    ? `${unreadyCount} ${unreadyCount === 1 ? "document is still processing and wasn't searched." : "documents are still processing and weren't searched."}`
    : null;
}

export async function resolveConversationScope(
  userId: string,
  scopeDocumentIds: string[],
  folderId?: string | null,
) {
  if (scopeDocumentIds.length === 0 && folderId) {
    const subtreeIds = await collectOwnedSubtreeIds(userId, folderId).catch(() => null);
    if (!subtreeIds) {
      return {
        readyIds: [] as string[],
        emptyReply: SCOPED_DELETED_MESSAGE,
        notice: null as string | null,
      };
    }

    const folderDocs = await prisma.document.findMany({
      where: { userId, folderId: { in: subtreeIds } },
      select: { id: true, currentVersionId: true },
    });

    if (folderDocs.length === 0) {
      return {
        readyIds: [] as string[],
        emptyReply: EMPTY_FOLDER_MESSAGE,
        notice: null as string | null,
      };
    }

    const readyIds = folderDocs.filter((d) => d.currentVersionId !== null).map((d) => d.id);
    const notice = countUnreadyNotice(folderDocs.length - readyIds.length);
    if (readyIds.length === 0) {
      return { readyIds, emptyReply: NO_DOCS_MESSAGE, notice };
    }
    return { readyIds, emptyReply: null, notice };
  }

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
    return { readyIds: [] as string[], emptyReply: null, notice: countUnreadyNotice(processingCount) };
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
  const notice = countUnreadyNotice(scopedDocs.length - readyIds.length);

  if (readyIds.length === 0) {
    return { readyIds, emptyReply: NO_DOCS_MESSAGE, notice };
  }
  return { readyIds, emptyReply: null, notice };
}

export async function saveAssistantReply(
  params: {
    userId: string;
    conversationId: string;
    content: string;
    status: "COMPLETE" | "NOT_FOUND" | "ERROR";
    notice: string | null;
    verification?: VerificationSummary | null;
    coverage?: StoredCoverage | null;
    reaskedFromMessageId?: string | null;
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
      supportingText: string | null;
    }>;
  },
  db: Prisma.TransactionClient = prisma,
) {
  const created = await db.message.create({
    data: {
      conversationId: params.conversationId,
      userId: params.userId,
      role: "ASSISTANT",
      content: params.content,
      status: params.status,
      notice: params.notice,
      verification: params.verification
        ? (params.verification as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
      coverage: params.coverage ? (params.coverage as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      reaskedFromMessageId: params.reaskedFromMessageId ?? null,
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
              supportingText: c.supportingText,
            })),
          }
        : undefined,
    },
    select: {
      id: true,
      content: true,
      status: true,
      notice: true,
      verification: true,
      coverage: true,
      reaskedFromMessageId: true,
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
    verification: (created.verification as VerificationSummary | null) ?? null,
    coverage: toCoverageDto(created.coverage),
    listHint: false,
    reaskedFromMessageId: created.reaskedFromMessageId,
    outdatedInfo: null as OutdatedInfoDto | null,
    citations: created.citations.map(toCitationDto),
    ...(created.notice ? { notice: created.notice } : {}),
  };
}
