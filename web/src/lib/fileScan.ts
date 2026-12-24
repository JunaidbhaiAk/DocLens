import type { DocumentVersionDetailDto } from "./types";

/** Why the stored file cannot be opened yet or at all. Null: it can. */
export function fileBlockedReason(version: DocumentVersionDetailDto): string | null {
  if (version.errorCode === "FILE_INFECTED") {
    return "This file was blocked because it contains a known virus.";
  }
  if (version.scannedAt) return null;
  if (version.status === "QUEUED" || version.status === "PROCESSING") {
    return "This file is waiting to be checked for viruses. The preview appears here once it is cleared.";
  }
  return "This file was never checked for viruses, so it cannot be opened. Upload it again to check it.";
}
