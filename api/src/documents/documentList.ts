import { prisma } from "../lib/prisma.js";
import { getCitedCountsByDocument } from "./documentDeletion.js";
import { type DocumentListDto, type DocumentRow, toDocumentListDto } from "./documentDtos.js";

async function listPreparingVersionIds(userId: string): Promise<Set<string>> {
  const jobs = await prisma.job.findMany({
    where: {
      userId,
      type: { in: ["OVERVIEW", "WATCH_OUTS", "CHANGE_SUMMARY"] },
      status: { in: ["QUEUED", "RUNNING"] },
    },
    select: { targetId: true },
  });
  return new Set(jobs.map((job) => job.targetId));
}

/**
 * Jobs are read before the documents: one finishing in between then shows as still preparing (the
 * next poll fixes it), never as done with stale data.
 */
export async function loadDocumentListDtos(
  userId: string,
  loadRows: () => Promise<DocumentRow[]>,
): Promise<DocumentListDto[]> {
  const preparing = await listPreparingVersionIds(userId);
  const rows = await loadRows();
  const citedMap = await getCitedCountsByDocument(rows.map((d) => d.id));
  return rows.map((doc) => toDocumentListDto(doc, citedMap.get(doc.id) ?? 0, preparing));
}

export async function toSingleDocumentListDto(
  userId: string,
  row: DocumentRow,
): Promise<DocumentListDto> {
  const preparing = await listPreparingVersionIds(userId);
  const citedMap = await getCitedCountsByDocument([row.id]);
  return toDocumentListDto(row, citedMap.get(row.id) ?? 0, preparing);
}
