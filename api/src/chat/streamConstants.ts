import { env } from "../env.js";

export type StreamEventName = "stream" | "token" | "status" | "final" | "stopped" | "error";
export type StreamEmitter = (event: StreamEventName, data: unknown) => void;

export const STREAM_STALE_MS = 30_000;
export const STREAM_HEARTBEAT_INTERVAL_MS = 5_000;
export const STREAM_INTERRUPTED_MESSAGE = "The answer was interrupted. Please try again.";
export const STREAM_SOURCE_DELETED_MESSAGE =
  "A source document was deleted while answering. Please ask again.";

// Only a completed answer is replayed after it ends. Other outcomes keep no document text or titles.
export const NO_ANSWER_TEXT = { content: "", stages: [] };

export function expiresAtFromNow(): Date {
  return new Date(Date.now() + env.STREAM_TTL_MINUTES * 60_000);
}
