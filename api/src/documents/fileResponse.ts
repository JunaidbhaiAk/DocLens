import type { Request, Response } from "express";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { logger } from "../lib/logger.js";
import { openStoredFile, statStoredFile, type ByteRange } from "../lib/storage.js";

/**
 * One `bytes=` range within a file of `size` bytes. null means "send the whole file": no header,
 * a malformed one, or several ranges, all of which HTTP lets a server ignore.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  const [, first = "", last = ""] = match ?? [];
  if (!match || (!first && !last)) return null;

  if (!first) {
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 };
  }
  const start = Number(first);
  if (last && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: last ? Math.min(Number(last), size - 1) : size - 1 };
}

function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === "*" || tag === etag);
}

/**
 * pipeline destroys both ends: the storage stream when the browser leaves, and the response when
 * storage breaks, so a cut-off file never looks complete.
 */
async function streamToResponse(stream: Readable, res: Response): Promise<void> {
  try {
    await pipeline(stream, res);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ERR_STREAM_PREMATURE_CLOSE") {
      const errName = err instanceof Error ? err.name : "UnknownError";
      logger.warn({ errName }, "File download stopped early");
    }
  }
}

/** Sends a stored file the caller has already checked the user owns. */
export async function sendStoredFile(
  req: Request,
  res: Response,
  file: { storageKey: string; mimeType: string },
): Promise<void> {
  const { size, etag } = await statStoredFile(file.storageKey);
  // Headers are set only once nothing can fail, so an error reply is never cached as the file.
  const headers = {
    "Content-Type": file.mimeType,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
    ETag: etag,
  };

  if (matchesEtag(req.headers["if-none-match"], etag)) {
    res.status(304).set(headers).end();
    return;
  }

  const ifRange = req.headers["if-range"];
  const useRange = req.method === "GET" && (ifRange === undefined || ifRange === etag);
  const range = useRange ? parseRange(req.headers.range, size) : null;

  if (range === "unsatisfiable") {
    res.status(416).set({ "Content-Range": `bytes */${size}`, "Content-Length": "0" }).end();
    return;
  }

  if (req.method === "HEAD") {
    res.status(200).set(headers).set("Content-Length", String(size)).end();
    return;
  }

  const { stream, contentLength } = await openStoredFile(file.storageKey, range ?? undefined);
  res.status(range ? 206 : 200).set(headers).set("Content-Length", String(contentLength));
  if (range) {
    res.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  }

  await streamToResponse(stream, res);
}
