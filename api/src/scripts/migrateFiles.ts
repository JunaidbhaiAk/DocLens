import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  ensureBucket,
  isStorageKey,
  MissingFileError,
  readStoredFile,
  removeFileIfExists,
  saveUploadedFile,
  statStoredFile,
} from "../lib/storage.js";

const PAGE_SIZE = 100;

export interface MigrationReport {
  copied: number;
  skipped: number;
  missing: number;
  /** Version ids whose file did not match its checksum. */
  failed: string[];
}

type Outcome = "copied" | "skipped" | "missing" | "failed";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

async function isStored(key: string): Promise<boolean> {
  try {
    await statStoredFile(key);
    return true;
  } catch (err) {
    if (err instanceof MissingFileError) return false;
    throw err;
  }
}

/** null when the old volume no longer has the file. The folder is only ever read. */
async function readOldFile(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function copyVersionFile(
  uploadDir: string,
  version: { storageKey: string; sha256: string },
): Promise<Outcome> {
  const { storageKey } = version;
  if (!isStorageKey(storageKey)) return "failed";
  if (await isStored(storageKey)) return "skipped";

  const oldPath = resolve(uploadDir, storageKey);
  const original = await readOldFile(oldPath);
  if (!original) return "missing";
  if (sha256(original) !== version.sha256) return "failed";

  const [userId = "", versionId = ""] = storageKey.split("/");
  await saveUploadedFile(oldPath, userId, versionId);
  let verified = false;
  try {
    verified = sha256(await readStoredFile(storageKey)) === version.sha256;
  } finally {
    // An object that was not verified must not stay: the next run would skip it as done.
    if (!verified) await removeFileIfExists(storageKey);
  }
  return verified ? "copied" : "failed";
}

export async function migrateFiles(uploadDir: string = env.UPLOAD_DIR): Promise<MigrationReport> {
  await ensureBucket();
  const report: MigrationReport = { copied: 0, skipped: 0, missing: 0, failed: [] };
  let lastId: string | undefined;

  for (;;) {
    const versions = await prisma.documentVersion.findMany({
      where: lastId ? { id: { gt: lastId } } : {},
      orderBy: { id: "asc" },
      take: PAGE_SIZE,
      select: { id: true, storageKey: true, sha256: true },
    });
    for (const version of versions) {
      const outcome = await copyVersionFile(uploadDir, version);
      if (outcome === "failed") {
        report.failed.push(version.id);
        logger.error({ versionId: version.id }, "File did not match its checksum");
      } else {
        report[outcome] += 1;
      }
    }
    lastId = versions.at(-1)?.id;
    if (versions.length < PAGE_SIZE) return report;
  }
}

async function main(): Promise<void> {
  try {
    const { failed, ...counts } = await migrateFiles();
    logger.info({ ...counts, failed: failed.length }, "File move finished");
    if (failed.length > 0) {
      logger.error(
        { failed: failed.length },
        "File move failed: some files did not match their checksum. The old files are untouched.",
      );
      process.exitCode = 1;
    }
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.error({ errName }, "File move failed. The old files are untouched.");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
