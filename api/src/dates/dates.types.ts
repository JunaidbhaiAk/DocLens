// Shared contract for F5 key dates. web/src/lib/types.ts mirrors the DTOs.

export const KEY_DATE_TYPES = [
  "RENEWAL",
  "EXPIRY",
  "PAYMENT_DUE",
  "NOTICE_DEADLINE",
  "OTHER_DEADLINE",
] as const;

export type KeyDateTypeName = (typeof KEY_DATE_TYPES)[number];

export interface KeyDateDto {
  id: string;
  type: KeyDateTypeName;
  title: string;
  quote: string;
  page: number | null;
  sectionPath: string | null;
  /** The date exactly as the document writes it. */
  dateText: string;
  /** YYYY-MM-DD, only when the quote holds one full, unambiguous date. Otherwise null. */
  date: string | null;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  mimeType: string;
}

export type KeyDateScanState = "SCANNED" | "SCANNING" | "FAILED" | "NOT_SCANNED";

export interface KeyDateDocumentDto {
  documentId: string;
  title: string;
  state: KeyDateScanState;
  /** Dates kept for the current version. */
  found: number;
  /** The document was too long to scan fully, or had more dates than we keep. */
  capped: boolean;
}

/** GET /api/dates. Dated items first in date order, then undated ones. */
export interface KeyDatesDto {
  dates: KeyDateDto[];
  /** Every document that has a current version. */
  documents: KeyDateDocumentDto[];
}

export interface CalendarEvent {
  documentId: string;
  type: KeyDateTypeName;
  title: string;
  documentTitle: string;
  page: number | null;
  /** YYYY-MM-DD */
  date: string;
}
