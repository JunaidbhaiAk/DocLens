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

export interface VersionSummaryDto {
  id: string;
  versionNumber: number;
  status: VersionStatus;
  stage: string | null;
  pageCount: number | null;
  readyAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface DocumentListDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  citedMessageCount: number;
  suggestedQuestions: string[];
  currentVersion: VersionSummaryDto | null;
  latestVersion: VersionSummaryDto | null;
  pendingVersion: VersionSummaryDto | null;
}

export interface DocumentVersionDetailDto extends VersionSummaryDto {
  mimeType: string;
  sizeBytes: number;
  citedMessageCount: number;
  overview: DocumentOverviewDto | null;
}

export interface DocumentDetailDto {
  id: string;
  title: string;
  currentVersionId: string | null;
  citedMessageCount: number;
  createdAt: string;
  updatedAt: string;
  versions: DocumentVersionDetailDto[];
}

export interface ConversationDto {
  id: string;
  title: string | null;
  scopeDocumentIds: string[];
  createdAt: string;
  updatedAt: string;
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
  createdAt: string;
  citations: CitationDto[];
}

export interface SseFinalPayload {
  messageId: string;
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  citations: CitationDto[];
  notice?: string;
}
