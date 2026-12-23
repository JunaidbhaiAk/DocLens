import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { readFile, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { env } from "../env.js";
import { AppError } from "./errors.js";
import { logger } from "./logger.js";
import { s3 } from "./s3.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_RE = new RegExp(`^${UUID}/${UUID}$`, "i");
/** The S3 limit for one DeleteObjects request. */
const MAX_KEYS_PER_DELETE = 1000;
const USER_ID_RE = new RegExp(`^${UUID}$`, "i");

/** The database names a file that is not in the bucket. Answers 404 if it reaches a route. */
export class MissingFileError extends AppError {
  constructor() {
    super(404, "NOT_FOUND", "File not found.");
    this.name = "MissingFileError";
  }
}

export interface ByteRange {
  start: number;
  /** Inclusive, as in HTTP. */
  end: number;
}

export interface StoredFileInfo {
  size: number;
  etag: string;
}

export interface StoredListing {
  key: string;
  lastModified: Date;
}

export function getStorageKey(userId: string, versionId: string): string {
  return `${userId}/${versionId}`;
}

export function isStorageKey(key: string): boolean {
  return KEY_RE.test(key);
}

function assertStorageKey(key: string): void {
  if (!isStorageKey(key)) {
    throw new Error("Invalid storage key");
  }
}

function toStorageError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  const errName = err instanceof Error ? err.name : "UnknownError";
  // HeadObject has no body to carry a code, so it says NotFound. A missing bucket on a read says
  // NoSuchBucket and stays a 503: the file is not known to be gone.
  if (errName === "NoSuchKey" || errName === "NotFound") {
    return new MissingFileError();
  }
  const httpStatus = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  // The SDK's own message can carry the endpoint, so only the name and status are logged.
  logger.warn({ errName, httpStatus }, "Storage request failed");
  return new AppError(
    503,
    "STORAGE_UNAVAILABLE",
    "File storage is unavailable right now. Please try again in a moment.",
  );
}

async function call<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (err) {
    throw toStorageError(err);
  }
}

export async function ensureBucket(): Promise<void> {
  const Bucket = env.S3_BUCKET;
  await call(async () => {
    try {
      await s3.send(new HeadBucketCommand({ Bucket }));
      return;
    } catch (err) {
      if (!(err instanceof Error) || err.name !== "NotFound") throw err;
    }
    try {
      await s3.send(new CreateBucketCommand({ Bucket }));
    } catch (err) {
      // Another process created it between the two calls.
      if (!(err instanceof Error) || err.name !== "BucketAlreadyOwnedByYou") throw err;
    }
  });
}

/** Copies the file into the bucket. The source is left alone; the caller removes its temp file. */
export async function saveUploadedFile(
  tempPath: string,
  userId: string,
  versionId: string,
): Promise<string> {
  const Key = getStorageKey(userId, versionId);
  assertStorageKey(Key);
  // A buffer, not a stream: the SDK can only retry a body it can send again.
  const Body = await readFile(tempPath);
  await call(() => s3.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key, Body })));
  return Key;
}

export async function readStoredFile(Key: string): Promise<Buffer> {
  assertStorageKey(Key);
  return call(async () => {
    const res = await s3.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key }));
    if (!res.Body) throw new Error("Empty storage response");
    return Buffer.from(await res.Body.transformToByteArray());
  });
}

export async function statStoredFile(Key: string): Promise<StoredFileInfo> {
  assertStorageKey(Key);
  const res = await call(() => s3.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key })));
  return { size: res.ContentLength ?? 0, etag: res.ETag ?? "" };
}

/** The caller must consume or destroy the stream: an abandoned one holds a connection. */
export async function openStoredFile(
  Key: string,
  range?: ByteRange,
): Promise<{ stream: Readable; contentLength: number }> {
  assertStorageKey(Key);
  const Range = range ? `bytes=${range.start}-${range.end}` : undefined;
  const res = await call(() =>
    s3.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key, Range })),
  );
  if (!(res.Body instanceof Readable)) {
    throw toStorageError(new Error("Empty storage response"));
  }
  return { stream: res.Body, contentLength: res.ContentLength ?? 0 };
}

/** Never throws: the hourly sweep finishes a removal that failed. */
export async function removeFileIfExists(storageKey: string): Promise<boolean> {
  try {
    assertStorageKey(storageKey);
    await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
    return true;
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ storageKey, errName }, "Failed to remove stored file");
    return false;
  }
}

/** One request for all keys, so a storage outage delays a big delete once, not once per file. Never throws. */
export async function removeFiles(storageKeys: string[]): Promise<void> {
  const keys = storageKeys.filter(isStorageKey);
  try {
    for (let i = 0; i < keys.length; i += MAX_KEYS_PER_DELETE) {
      await deleteObjects(keys.slice(i, i + MAX_KEYS_PER_DELETE));
    }
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ count: keys.length, errName }, "Failed to remove stored files");
  }
}

async function deleteObjects(keys: string[]): Promise<void> {
  const Objects = keys.map((Key) => ({ Key }));
  const res = await s3.send(
    new DeleteObjectsCommand({ Bucket: env.S3_BUCKET, Delete: { Objects, Quiet: true } }),
  );
  if (res.Errors?.length) {
    logger.warn({ count: res.Errors.length }, "Some stored files were not removed");
  }
}

async function listPage(prefix: string | undefined, token: string | undefined) {
  const res = await call(() =>
    s3.send(
      new ListObjectsV2Command({
        Bucket: env.S3_BUCKET,
        Prefix: prefix,
        ContinuationToken: token,
      }),
    ),
  );
  return {
    objects: res.Contents ?? [],
    next: res.IsTruncated ? res.NextContinuationToken : undefined,
  };
}

/** Every object in the bucket, fetched one page at a time as the caller reads. */
export async function* listStoredFiles(): AsyncGenerator<StoredListing> {
  let token: string | undefined;
  do {
    const page = await listPage(undefined, token);
    for (const { Key, LastModified } of page.objects) {
      if (Key && LastModified) yield { key: Key, lastModified: LastModified };
    }
    token = page.next;
  } while (token);
}

/** Never throws, so an account can be deleted while storage is down. */
export async function removeUserFiles(userId: string): Promise<void> {
  try {
    if (!USER_ID_RE.test(userId)) throw new Error("Invalid user id");
    let token: string | undefined;
    do {
      // The trailing slash keeps the prefix to this user's own folder.
      const page = await listPage(`${userId}/`, token);
      const keys = page.objects.flatMap(({ Key }) => (Key ? [Key] : []));
      if (keys.length > 0) await deleteObjects(keys);
      token = page.next;
    } while (token);
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ userId, errName }, "Failed to remove user files");
  }
}

export async function cleanupTempFile(tempPath: string | undefined): Promise<void> {
  if (!tempPath) {
    return;
  }
  await unlink(tempPath).catch(() => undefined);
}
