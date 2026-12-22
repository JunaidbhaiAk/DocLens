import type {
  CitationDto,
  KeyDateDocumentDto,
  KeyDateDto,
  KeyDateType,
} from "./types";

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export const KEY_DATE_TYPE_LABELS: Record<KeyDateType, string> = {
  RENEWAL: "Renewal",
  EXPIRY: "Expiry",
  PAYMENT_DUE: "Payment due",
  NOTICE_DEADLINE: "Notice deadline",
  OTHER_DEADLINE: "Other deadline",
};

export const KEY_DATE_TYPE_BADGE_VARIANT: Record<
  KeyDateType,
  "verified" | "warn" | "default" | "brand" | "outline"
> = {
  RENEWAL: "verified",
  EXPIRY: "warn",
  PAYMENT_DUE: "default",
  NOTICE_DEADLINE: "brand",
  OTHER_DEADLINE: "outline",
};

export interface DatedKeyDate {
  item: KeyDateDto;
  daysLeft: number;
}

export interface GroupedKeyDates {
  next30: DatedKeyDate[];
  later: DatedKeyDate[];
  undated: KeyDateDto[];
  past: DatedKeyDate[];
}

export interface ScanStateSummary {
  total: number;
  scanning: KeyDateDocumentDto[];
  failed: KeyDateDocumentDto[];
  notScanned: KeyDateDocumentDto[];
  capped: KeyDateDocumentDto[];
  scannedCount: number;
  canScanCount: number;
}

/** Formats the user's current local calendar day as YYYY-MM-DD. */
export function toLocalDateString(now: Date): string {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Parses YYYY-MM-DD strictly as a UTC midnight timestamp so time zones never shift a day. */
export function parseDateOnlyUtc(value: string): number | null {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const check = new Date(timestamp);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return timestamp;
}

/** Whole calendar days from `fromDate` to `targetDate` (positive means future). */
export function daysBetween(fromDate: string, targetDate: string): number | null {
  const fromMs = parseDateOnlyUtc(fromDate);
  const targetMs = parseDateOnlyUtc(targetDate);
  if (fromMs === null || targetMs === null) return null;
  return Math.round((targetMs - fromMs) / MS_PER_DAY);
}

export function formatDateOnly(value: string, month: "short" | "long" = "short"): string {
  const timestamp = parseDateOnlyUtc(value);
  if (timestamp === null) return value;
  return new Intl.DateTimeFormat(undefined, {
    month,
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(timestamp));
}

export function formatDaysLeft(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return `in ${days} days`;
  if (days === -1) return "1 day ago";
  return `${Math.abs(days)} days ago`;
}

function compareByText(a: KeyDateDto, b: KeyDateDto): number {
  return (
    a.documentTitle.localeCompare(b.documentTitle) ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)
  );
}

export function groupKeyDates(dates: KeyDateDto[], today: string): GroupedKeyDates {
  const next30: DatedKeyDate[] = [];
  const later: DatedKeyDate[] = [];
  const undated: KeyDateDto[] = [];
  const past: DatedKeyDate[] = [];

  for (const item of dates) {
    if (!item.date) {
      undated.push(item);
      continue;
    }
    const daysLeft = daysBetween(today, item.date);
    if (daysLeft === null) {
      undated.push(item);
    } else if (daysLeft < 0) {
      past.push({ item, daysLeft });
    } else if (daysLeft <= 30) {
      next30.push({ item, daysLeft });
    } else {
      later.push({ item, daysLeft });
    }
  }

  next30.sort((a, b) => a.daysLeft - b.daysLeft || compareByText(a.item, b.item));
  later.sort((a, b) => a.daysLeft - b.daysLeft || compareByText(a.item, b.item));
  past.sort((a, b) => b.daysLeft - a.daysLeft || compareByText(a.item, b.item));
  undated.sort(compareByText);

  return { next30, later, undated, past };
}

export function hasExportableDates(dates: KeyDateDto[], today: string): boolean {
  return dates.some((item) => {
    if (!item.date) return false;
    const diff = daysBetween(today, item.date);
    return diff !== null && diff >= 0;
  });
}

export function summarizeScanState(documents: KeyDateDocumentDto[]): ScanStateSummary {
  const scanning: KeyDateDocumentDto[] = [];
  const failed: KeyDateDocumentDto[] = [];
  const notScanned: KeyDateDocumentDto[] = [];
  const capped: KeyDateDocumentDto[] = [];
  let scannedCount = 0;

  for (const doc of documents) {
    if (doc.capped) capped.push(doc);
    if (doc.state === "SCANNING") {
      scanning.push(doc);
    } else if (doc.state === "FAILED") {
      failed.push(doc);
    } else if (doc.state === "NOT_SCANNED") {
      notScanned.push(doc);
    } else {
      scannedCount += 1;
    }
  }

  return {
    total: documents.length,
    scanning,
    failed,
    notScanned,
    capped,
    scannedCount,
    canScanCount: notScanned.length + failed.length,
  };
}

export function toCitationFromKeyDate(item: KeyDateDto): CitationDto {
  return {
    id: `key-date-${item.id}`,
    marker: 1,
    documentId: item.documentId,
    versionId: item.versionId,
    chunkId: null,
    documentTitle: item.documentTitle,
    versionNumber: item.versionNumber,
    pageStart: item.page,
    pageEnd: item.page,
    sectionPath: item.sectionPath,
    quote: item.quote,
    supportingText: item.quote,
    sourceDeleted: false,
    sourceSuperseded: false,
    mimeType: item.mimeType,
  };
}

export function buildCalendarDownloadUrl(today: string): string {
  return `/api/dates/calendar.ics?from=${encodeURIComponent(today)}`;
}
