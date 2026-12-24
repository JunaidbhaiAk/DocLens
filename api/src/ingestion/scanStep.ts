import type { ClaimedJob } from "../jobs/jobLease.js";
import { scanFile } from "../lib/scanner.js";
import { MissingFileError, readStoredFile } from "../lib/storage.js";
import { IngestionError } from "./types.js";
import { commitToVersion } from "./versionWrites.js";

export const FILE_INFECTED_MESSAGE = "This file was blocked because it contains a known virus.";

/** A storage outage passes through as a 503; a file that is gone fails at once. */
export async function readVersionFile(storageKey: string): Promise<Buffer> {
  try {
    return await readStoredFile(storageKey);
  } catch (err) {
    if (err instanceof MissingFileError) {
      throw new IngestionError(
        "PARSE_FAILED",
        "The uploaded file could not be found. Please upload it again.",
        { cause: err },
      );
    }
    throw err;
  }
}

/** Downloads and scans the file before anything opens it, returning the bytes for parsing. */
export async function scanVersionFile(
  job: ClaimedJob,
  signal: AbortSignal,
  version: { id: string; storageKey: string },
): Promise<Buffer> {
  const file = await readVersionFile(version.storageKey);
  const verdict = await scanFile(file, signal);
  if (verdict === "infected") {
    throw new IngestionError("FILE_INFECTED", FILE_INFECTED_MESSAGE);
  }
  await commitToVersion(job, signal, (tx) =>
    tx.documentVersion.update({
      where: { id: version.id },
      data: { scannedAt: new Date() },
    }),
  );
  return file;
}
