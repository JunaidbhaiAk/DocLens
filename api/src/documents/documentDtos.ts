import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { env } from "../env.js";
import { parseStoredWatchOuts } from "../ingestion/watchOuts.js";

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
      runAfter: true,
      mimeType: true,
      pageCount: true,
      overview: true,
      watchOuts: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
      changeSummaryTo: {
        select: {
          id: true,
          status: true,
          totalChanges: true,
          mostlyChanged: true,
          createdAt: true,
        },
      },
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
      runAfter: true,
      mimeType: true,
      pageCount: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
      changeSummaryTo: {
        select: {
          id: true,
          status: true,
          totalChanges: true,
          mostlyChanged: true,
          createdAt: true,
        },
      },
    },
  },
  _count: {
    select: { versions: true },
  },
} satisfies Prisma.DocumentSelect;

export type DocumentRow = Prisma.DocumentGetPayload<{ select: typeof documentSelect }>;

export type ChangeStatus = "READY" | "UNAVAILABLE" | "PENDING";

export function toChangeStatus(stored: string): ChangeStatus {
  return stored === "UNAVAILABLE" || stored === "PENDING" ? stored : "READY";
}

export interface VersionChangeMetaDto {
  id: string;
  status: ChangeStatus;
  totalChanges: number;
  mostlyChanged: boolean;
  createdAt: Date;
}

export interface VersionSummaryDto {
  id: string;
  versionNumber: number;
  status: string;
  stage: string | null;
  runAfter: Date | null;
  mimeType: string;
  pageCount: number | null;
  readyAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  changeSummary: VersionChangeMetaDto | null;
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
  watchOutCount: number;
  watchOutQuestions: string[];
  /** The live version's summary, watch-outs or change summary are still being written. */
  preparing: boolean;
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

const pageList = z.array(z.number().int().positive()).catch([]);
const readStatsSchema = z.object({
  skippedVisionPages: pageList.optional().default([]),
  unreadPages: pageList.optional().default([]),
});

export interface ReadNoticesDto {
  /** Scanned or image pages over the per-document vision limit: never read. */
  skippedVisionPages: number[];
  /** Pages the AI service could not read (no text layer either). */
  unreadPages: number[];
  visionPageLimit: number;
}

/** What the document page tells the user about pages that were not read (TECH-06 F7). */
export function readNoticesFromParseStats(parseStats: Prisma.JsonValue | null): ReadNoticesDto {
  const parsed = readStatsSchema.safeParse(parseStats ?? {});
  return {
    skippedVisionPages: parsed.success ? parsed.data.skippedVisionPages : [],
    unreadPages: parsed.success ? parsed.data.unreadPages : [],
    visionPageLimit: env.MAX_VISION_PAGES,
  };
}

export function mapChangeMeta(
  row: { id: string; status: string; totalChanges: number; mostlyChanged: boolean; createdAt: Date } | null | undefined,
): VersionChangeMetaDto | null {
  if (!row) return null;
  return {
    id: row.id,
    status: toChangeStatus(row.status),
    totalChanges: row.totalChanges,
    mostlyChanged: row.mostlyChanged,
    createdAt: row.createdAt,
  };
}

export function toDocumentListDto(
  row: DocumentRow,
  citedMessageCount: number,
  preparingVersionIds: ReadonlySet<string>,
): DocumentListDto {
  const latestRaw = row.versions[0] ?? null;
  const latestVersion: VersionSummaryDto | null = latestRaw
    ? {
        id: latestRaw.id,
        versionNumber: latestRaw.versionNumber,
        status: latestRaw.status,
        stage: latestRaw.stage,
        runAfter: latestRaw.runAfter,
        mimeType: latestRaw.mimeType,
        pageCount: latestRaw.pageCount,
        readyAt: latestRaw.readyAt,
        errorCode: latestRaw.errorCode,
        errorMessage: latestRaw.errorMessage,
        createdAt: latestRaw.createdAt,
        changeSummary: mapChangeMeta(latestRaw.changeSummaryTo),
      }
    : null;
  const isPending =
    latestVersion !== null &&
    (latestVersion.status === "QUEUED" || latestVersion.status === "PROCESSING");

  const currentVersion = row.currentVersion
    ? {
        id: row.currentVersion.id,
        versionNumber: row.currentVersion.versionNumber,
        status: row.currentVersion.status,
        stage: row.currentVersion.stage,
        runAfter: row.currentVersion.runAfter,
        mimeType: row.currentVersion.mimeType,
        pageCount: row.currentVersion.pageCount,
        readyAt: row.currentVersion.readyAt,
        errorCode: row.currentVersion.errorCode,
        errorMessage: row.currentVersion.errorMessage,
        createdAt: row.currentVersion.createdAt,
        changeSummary: mapChangeMeta(row.currentVersion.changeSummaryTo),
      }
    : null;

  const parsedWatchOuts = parseStoredWatchOuts(row.currentVersion?.watchOuts);
  const watchOutItems = parsedWatchOuts?.status === "READY" ? parsedWatchOuts.items : [];

  return {
    id: row.id,
    title: row.title,
    folderId: row.folderId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    versionCount: row._count.versions,
    citedMessageCount,
    suggestedQuestions: extractSuggestedQuestions(row.currentVersion?.overview),
    watchOutCount: watchOutItems.length,
    watchOutQuestions: watchOutItems.slice(0, 2).map((item) => item.question),
    preparing: currentVersion !== null && preparingVersionIds.has(currentVersion.id),
    currentVersion,
    latestVersion,
    pendingVersion: isPending ? latestVersion : null,
  };
}
