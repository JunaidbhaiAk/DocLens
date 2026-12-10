import type { Prisma } from "@prisma/client";
import { getCitedCountsByDocument } from "./documentDeletion.js";

export const documentSelect = {
  id: true,
  title: true,
  folderId: true,
  createdAt: true,
  updatedAt: true,
  currentVersion: {
    select: {
      id: true,
      versionNumber: true,
      status: true,
      stage: true,
      mimeType: true,
      pageCount: true,
      overview: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
    },
  },
  versions: {
    orderBy: { versionNumber: "desc" as const },
    take: 1,
    select: {
      id: true,
      versionNumber: true,
      status: true,
      stage: true,
      mimeType: true,
      pageCount: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
    },
  },
  _count: {
    select: { versions: true },
  },
} satisfies Prisma.DocumentSelect;

export type DocumentRow = Prisma.DocumentGetPayload<{ select: typeof documentSelect }>;

export interface VersionSummaryDto {
  id: string;
  versionNumber: number;
  status: string;
  stage: string | null;
  mimeType: string;
  pageCount: number | null;
  readyAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
}

export interface DocumentListDto {
  id: string;
  title: string;
  folderId: string | null;
  createdAt: Date;
  updatedAt: Date;
  versionCount: number;
  citedMessageCount: number;
  suggestedQuestions: string[];
  currentVersion: VersionSummaryDto | null;
  latestVersion: VersionSummaryDto | null;
  pendingVersion: VersionSummaryDto | null;
}

function extractSuggestedQuestions(overview: Prisma.JsonValue | null | undefined): string[] {
  if (
    typeof overview === "object" &&
    overview !== null &&
    "suggestedQuestions" in overview &&
    Array.isArray((overview as { suggestedQuestions?: unknown }).suggestedQuestions)
  ) {
    return (overview as { suggestedQuestions: unknown[] }).suggestedQuestions.filter(
      (q): q is string => typeof q === "string" && q.trim().length > 0,
    );
  }
  return [];
}

export function toDocumentListDto(row: DocumentRow, citedMessageCount: number): DocumentListDto {
  const latestVersion = row.versions[0] ?? null;
  const isPending =
    latestVersion !== null &&
    (latestVersion.status === "QUEUED" || latestVersion.status === "PROCESSING");

  const currentVersion = row.currentVersion
    ? {
        id: row.currentVersion.id,
        versionNumber: row.currentVersion.versionNumber,
        status: row.currentVersion.status,
        stage: row.currentVersion.stage,
        mimeType: row.currentVersion.mimeType,
        pageCount: row.currentVersion.pageCount,
        readyAt: row.currentVersion.readyAt,
        errorCode: row.currentVersion.errorCode,
        errorMessage: row.currentVersion.errorMessage,
        createdAt: row.currentVersion.createdAt,
      }
    : null;

  return {
    id: row.id,
    title: row.title,
    folderId: row.folderId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    versionCount: row._count.versions,
    citedMessageCount,
    suggestedQuestions: extractSuggestedQuestions(row.currentVersion?.overview),
    currentVersion,
    latestVersion,
    pendingVersion: isPending ? latestVersion : null,
  };
}

export async function toDocumentListDtos(rows: DocumentRow[]): Promise<DocumentListDto[]> {
  const citedMap = await getCitedCountsByDocument(rows.map((d) => d.id));
  return rows.map((doc) => toDocumentListDto(doc, citedMap.get(doc.id) ?? 0));
}
