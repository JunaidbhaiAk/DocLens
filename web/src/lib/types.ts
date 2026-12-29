export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export interface UserDto {
  id: string;
  email: string;
}

export type VersionStatus = "QUEUED" | "PROCESSING" | "READY" | "SUPERSEDED" | "FAILED";

export interface DocumentOverviewDto {
  summary: string;
  keyTopics: string[];
  suggestedQuestions: string[];
}

export type WatchOutCategory =
  | "NOT_COVERED"
  | "COSTS_AND_PENALTIES"
  | "DEADLINES"
  | "RENEWALS_AND_LOCK_INS"
  | "YOUR_OBLIGATIONS"
  | "LIMITS_AND_CAPS";

export interface WatchOutItemDto {
  id: string;
  category: WatchOutCategory;
  title: string;
  quote: string;
  page: number | null;
  sectionPath: string | null;
  keyFigures: string[];
  limitsQuote: string | null;
  limitsPage: number | null;
  question: string;
  changeStatus: "NEW" | "CHANGED" | null;
  previousFigure: string | null;
  changedFigure: string | null;
}

export interface DocumentWatchOutsDto {
  status: "READY" | "UNAVAILABLE";
  items: WatchOutItemDto[];
  totalFound: number;
  cappedAtPages: number | null;
  versionNumber: number;
  generatedAt: string;
}

export interface VersionChangeMetaDto {
  id: string;
  status: "READY" | "UNAVAILABLE" | "PENDING";
  totalChanges: number;
  mostlyChanged: boolean;
  createdAt: string;
}

export interface JobDto {
  id: string;
  type: "OVERVIEW" | "WATCH_OUTS" | "CHANGE_SUMMARY";
  targetId: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
  attempts: number;
  runAfter: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VersionSummaryDto {
  id: string;
  versionNumber: number;
  status: VersionStatus;
  stage: string | null;
  runAfter?: string | null;
  mimeType: string;
  pageCount: number | null;
  readyAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  changeSummary: VersionChangeMetaDto | null;
}

export type VersionChangeKind = "NUMBERS" | "CHANGED" | "ADDED" | "REMOVED";

export interface VersionChangeItemDto {
  id: string;
  kind: VersionChangeKind;
  title: string;
  sectionPath: string | null;
  oldQuote: string | null;
  newQuote: string | null;
  oldPage: number | null;
  newPage: number | null;
  numberLabel: string | null;
  numberOld: string | null;
  numberNew: string | null;
}

export interface AffectedAnswerDto {
  messageId: string;
  conversationId: string;
  chatTitle: string | null;
  question: string;
  askedAt: string;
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
    status: "READY" | "UNAVAILABLE" | "PENDING";
    totalChanges: number;
    mostlyChanged: boolean;
    changes: VersionChangeItemDto[];
    createdAt: string;
  };
  answersAffected: {
    changed: AffectedAnswerDto[];
    unchanged: AffectedAnswerDto[];
  };
  retryJob?: JobDto | null;
}

export interface DocumentListDto {
  id: string;
  title: string;
  folderId: string | null;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  citedMessageCount: number;
  suggestedQuestions: string[];
  watchOutCount: number;
  watchOutQuestions: string[];
  currentVersion: VersionSummaryDto | null;
  latestVersion: VersionSummaryDto | null;
  pendingVersion: VersionSummaryDto | null;
  preparing: boolean;
}

export interface DocumentVersionDetailDto extends VersionSummaryDto {
  mimeType: string;
  sizeBytes: number;
  /** When the virus scan found the file clean; null until then. */
  scannedAt: string | null;
  citedMessageCount: number;
  overview: DocumentOverviewDto | null;
  watchOuts: DocumentWatchOutsDto | null;
  /** Scanned or image pages over the per-document vision limit (never read). */
  skippedVisionPages: number[];
  /** Pages the AI service could not read right now. */
  unreadPages: number[];
  visionPageLimit: number;
}

export interface FolderBreadcrumbDto {
  id: string;
  name: string;
}

export interface ConversationDto {
  id: string;
  title: string | null;
  folderId: string | null;
  folderName: string | null;
  scopeDocumentIds: string[];
  hasOutdatedAnswers?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailDto {
  id: string;
  title: string;
  folderId: string | null;
  breadcrumbs: FolderBreadcrumbDto[];
  conversations: ConversationDto[];
  currentVersionId: string | null;
  citedMessageCount: number;
  overviewJob?: JobDto | null;
  watchOutsJob?: JobDto | null;
  changeSummaryJob?: JobDto | null;
  createdAt: string;
  updatedAt: string;
  versions: DocumentVersionDetailDto[];
}

export interface FolderSummaryDto {
  id: string;
  name: string;
  parentId: string | null;
  documentCount: number;
  subfolderCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceFolderNode extends FolderSummaryDto {
  children: WorkspaceFolderNode[];
  documents: DocumentListDto[];
}

export interface FolderDetailDto {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  breadcrumbs: FolderBreadcrumbDto[];
  subfolders: FolderSummaryDto[];
  documents: DocumentListDto[];
  conversations: ConversationDto[];
  counts: {
    documents: number;
    directDocuments: number;
    subfolders: number;
  };
}

export interface WorkspaceTreeDto {
  folders: WorkspaceFolderNode[];
  rootDocuments: DocumentListDto[];
  recentDocuments: DocumentListDto[];
  conversations: ConversationDto[];
}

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

export interface FlaggedNumberItem {
  kind: "not_found" | "bad_calculation";
  raw: string;
  excerpt: string;
  reason: string;
  citationMarkers: number[];
  unambiguous: boolean;
}

export interface VerificationSummary {
  totalNumbers: number;
  unverifiedCount: number;
  badCalculations: number;
  items: FlaggedNumberItem[];
}

export interface OutdatedInfoDto {
  strength: "changed" | "unchanged";
  oldVersionNumber: number;
  newVersionNumber: number;
  outdatedDocTitles: string[];
  totalCitedDocs: number;
  reaskedVersionNumber: number | null;
  reaskMessageId: string | null;
}

// Find all (F3): the receipt text is built on the server from counts only.
export interface CoverageDto {
  read: number;
  total: number;
  failed: number;
  documents: number;
  itemsFound: number;
  itemsShown: number;
  receipt: string;
  incomplete: boolean;
}

export interface MessageDto {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  notice: string | null;
  verification: VerificationSummary | null;
  coverage: CoverageDto | null;
  /** A normal answer to a list-like question: offer "Search every passage". */
  listHint: boolean;
  reaskedFromMessageId: string | null;
  outdatedInfo: OutdatedInfoDto | null;
  createdAt: string;
  citations: CitationDto[];
}

export type SseStatusPayload =
  | { stage: "understanding"; text: string; detail?: { query: string } }
  | { stage: "searching"; text: string }
  | {
      stage: "found";
      text: string;
      detail?: {
        passages: number;
        documents: Array<{ id: string; title: string }>;
        pages: Array<{ documentId: string; title: string; page: number | null }>;
      };
    }
  | { stage: "notFound"; text: string; detail?: { documentsSearched: number } }
  | { stage: "reading"; text: string; detail?: { read: number; total: number } }
  | { stage: "writing"; text: string }
  | { stage: "verifying"; text: string };

export interface SseFinalPayload {
  messageId: string;
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  verification?: VerificationSummary | null;
  coverage?: CoverageDto | null;
  listHint?: boolean;
  reaskedFromMessageId?: string | null;
  outdatedInfo?: OutdatedInfoDto | null;
  citations: CitationDto[];
  notice?: string;
}

export interface ActiveStreamDto {
  streamId: string;
  userMessageId: string;
  status: "RUNNING";
  seq: number;
  stageCount: number;
  startedAt: string;
}

/** F5 key dates. Mirrors api/src/dates/dates.types.ts. */
export type KeyDateType = "RENEWAL" | "EXPIRY" | "PAYMENT_DUE" | "NOTICE_DEADLINE" | "OTHER_DEADLINE";

export interface KeyDateDto {
  id: string;
  type: KeyDateType;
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
