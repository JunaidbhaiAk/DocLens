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
  currentVersion: VersionSummaryDto | null;
  latestVersion: VersionSummaryDto | null;
  pendingVersion: VersionSummaryDto | null;
}
