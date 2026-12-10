import { createReadStream, type ReadStream } from "node:fs";
import { copyFile, mkdir, rename, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env } from "../env.js";
import { logger } from "./logger.js";

export function getStorageKey(userId: string, versionId: string): string {
  return `${userId}/${versionId}`;
}

export function resolveStoragePath(storageKey: string): string {
  const baseDir = resolve(env.UPLOAD_DIR);
  const fullPath = resolve(baseDir, storageKey);
  if (!fullPath.startsWith(`${baseDir}${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error("Invalid storage key path");
  }
  return fullPath;
}

export async function saveUploadedFile(
  tempPath: string,
  userId: string,
  versionId: string,
): Promise<string> {
  const storageKey = getStorageKey(userId, versionId);
  const userDir = resolve(env.UPLOAD_DIR, userId);
  const destPath = join(userDir, versionId);

  await mkdir(userDir, { recursive: true });

  try {
    await rename(tempPath, destPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") {
      throw err;
    }
    await copyFile(tempPath, destPath);
    await unlink(tempPath).catch(() => undefined);
  }

  return storageKey;
}

export async function removeFileIfExists(storageKey: string): Promise<void> {
  try {
    await rm(resolveStoragePath(storageKey), { force: true });
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ storageKey, errName }, "Failed to remove stored file");
  }
}

export async function cleanupTempFile(tempPath: string | undefined): Promise<void> {
  if (!tempPath) {
    return;
  }
  await unlink(tempPath).catch(() => undefined);
}

export function createStoredFileStream(storageKey: string): ReadStream {
  return createReadStream(resolveStoragePath(storageKey));
}
