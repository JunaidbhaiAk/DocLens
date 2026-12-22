import type { JobStatus } from "@prisma/client";
import { wakeIngestionWorker } from "../ingestion/worker.js";
import { enqueueJob } from "../jobs/jobStore.js";
import { prisma } from "../lib/prisma.js";
import { buildCalendar } from "./calendar.js";
import type { KeyDateDto, KeyDateScanState, KeyDatesDto } from "./dates.types.js";

/** This user's documents with their live version. Everything below is limited to these versions. */
async function listCurrentVersions(userId: string) {
  const documents = await prisma.document.findMany({
    where: { userId, currentVersionId: { not: null } },
    orderBy: [{ title: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      currentVersion: {
        select: {
          id: true,
          versionNumber: true,
          mimeType: true,
          status: true,
          keyDatesScannedAt: true,
          keyDatesCapped: true,
        },
      },
    },
  });
  return documents.flatMap(({ currentVersion, ...document }) =>
    currentVersion ? [{ ...document, version: currentVersion }] : [],
  );
}

function toDay(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/** `jobs` holds this version's job statuses, newest first. */
function scanState(scanned: boolean, jobs: JobStatus[]): KeyDateScanState {
  if (jobs.includes("QUEUED") || jobs.includes("RUNNING")) return "SCANNING";
  if (scanned) return "SCANNED";
  return jobs[0] === "FAILED" ? "FAILED" : "NOT_SCANNED";
}

export async function getKeyDates(userId: string): Promise<KeyDatesDto> {
  const documents = await listCurrentVersions(userId);
  const versionIds = documents.map((d) => d.version.id);
  const [rows, jobs] = await Promise.all([
    prisma.keyDate.findMany({
      where: { userId, versionId: { in: versionIds } },
      orderBy: [{ date: { sort: "asc", nulls: "last" } }, { documentId: "asc" }, { page: "asc" }, { id: "asc" }],
    }),
    prisma.job.findMany({
      where: { userId, type: "KEY_DATES", targetId: { in: versionIds } },
      orderBy: { createdAt: "desc" },
      select: { targetId: true, status: true },
    }),
  ]);
  const byVersion = new Map(documents.map((d) => [d.version.id, d]));

  const dates = rows.flatMap((row): KeyDateDto[] => {
    const document = byVersion.get(row.versionId);
    if (!document) return [];
    const { userId: _owner, date, ...fields } = row;
    return [
      {
        ...fields,
        date: toDay(date),
        documentTitle: document.title,
        versionNumber: document.version.versionNumber,
        mimeType: document.version.mimeType,
      },
    ];
  });

  return {
    dates,
    documents: documents.map(({ id, title, version }) => ({
      documentId: id,
      title,
      state: scanState(
        version.keyDatesScannedAt !== null,
        jobs.filter((job) => job.targetId === version.id).map((job) => job.status),
      ),
      found: rows.filter((row) => row.versionId === version.id).length,
      capped: version.keyDatesCapped,
    })),
  };
}

export async function scanKeyDates(userId: string): Promise<{ queued: number }> {
  const documents = await listCurrentVersions(userId);
  let queued = 0;
  for (const { version } of documents) {
    if (version.status !== "READY" || version.keyDatesScannedAt !== null) continue;
    // An active job is returned as is, so pressing the button twice queues nothing new.
    const { created } = await enqueueJob(userId, "KEY_DATES", version.id);
    if (created) queued += 1;
  }
  if (queued > 0) wakeIngestionWorker();
  return { queued };
}

export async function getKeyDateCalendar(userId: string, from: string): Promise<string> {
  const { dates } = await getKeyDates(userId);
  // YYYY-MM-DD sorts as text, and `dates` is already in date order.
  const events = dates.flatMap(({ date, documentId, type, title, documentTitle, page }) =>
    date && date >= from ? [{ documentId, type, title, documentTitle, page, date }] : [],
  );
  return buildCalendar(events, new Date());
}
