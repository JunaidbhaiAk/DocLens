import net from "node:net";
import { Readable } from "node:stream";
import { env } from "../env.js";
import { AppError } from "./errors.js";
import { logger } from "./logger.js";

export type ScanVerdict = "clean" | "infected";

// Longer than clamd needs to load a new virus list, during which it accepts files but does not answer.
const SCAN_TIMEOUT_MS = 60_000;
const CHUNK_BYTES = 64 * 1024;
const MAX_REPLY_BYTES = 4096;

/** clamd's INSTREAM command: each chunk after its length, then a length of zero. */
function* frames(file: Buffer): Generator<Buffer> {
  yield Buffer.from("zINSTREAM\0");
  for (let offset = 0; offset < file.length; offset += CHUNK_BYTES) {
    const chunk = file.subarray(offset, offset + CHUNK_BYTES);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(chunk.length);
    yield length;
    yield chunk;
  }
  yield Buffer.alloc(4);
}

/** Null: anything but a clear answer, such as "INSTREAM size limit exceeded. ERROR". */
function readVerdict(reply: string): ScanVerdict | null {
  if (reply === "stream: OK") return "clean";
  const signature = /^stream: (.+) FOUND$/.exec(reply)?.[1];
  if (!signature) return null;
  logger.warn({ signature }, "Virus found in an uploaded file");
  return "infected";
}

/** The raw reply, up to clamd's closing NUL or the end of the connection. */
function exchange(file: Buffer, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const limits = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
    const socket = net.connect({
      host: env.SCANNER_HOST,
      port: env.SCANNER_PORT,
      signal: AbortSignal.any(limits),
    });
    let reply = "";
    const settle = (finish: () => void) => {
      finish();
      socket.destroy();
    };
    socket.on("data", (data: Buffer) => {
      reply += data.toString("latin1");
      const end = reply.indexOf("\0");
      // clamd may answer before it has read the whole file; its answer counts.
      if (end >= 0) settle(() => resolve(reply.slice(0, end)));
      else if (reply.length > MAX_REPLY_BYTES) settle(() => reject(new Error("Reply too long")));
    });
    socket.on("end", () => settle(() => resolve(reply)));
    socket.on("error", reject);
    socket.on("close", () => reject(new Error("Connection closed")));
    Readable.from(frames(file)).pipe(socket, { end: false });
  });
}

/**
 * Asks ClamAV about a file. Only its exact "OK" means clean. No clear answer is an outage of our own
 * (503), so the document waits and is never opened unscanned.
 */
export async function scanFile(
  file: Buffer,
  signal?: AbortSignal,
  timeoutMs: number = SCAN_TIMEOUT_MS,
): Promise<ScanVerdict> {
  signal?.throwIfAborted();
  let reason: string;
  try {
    const verdict = readVerdict(await exchange(file, timeoutMs, signal));
    if (verdict) return verdict;
    reason = "UnclearReply";
  } catch (err) {
    signal?.throwIfAborted();
    const { code, name } = err as NodeJS.ErrnoException;
    reason = code ?? name;
  }
  logger.warn({ reason }, "Virus scanner gave no answer");
  throw new AppError(503, "SCANNER_UNAVAILABLE", "The virus scanner is unavailable right now.");
}
