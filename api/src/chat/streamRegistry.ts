import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { expiresAtFromNow, NO_ANSWER_TEXT, STREAM_INTERRUPTED_MESSAGE } from "./streamConstants.js";
import { publishStreamTick } from "./streamSignals.js";

const activeControllers = new Map<string, AbortController>();
const inFlightStreams = new Set<Promise<void>>();

export function registerLocalStream(streamId: string, controller: AbortController): void {
  activeControllers.set(streamId, controller);
}

export function unregisterLocalStream(streamId: string): void {
  activeControllers.delete(streamId);
}

export function trackStreamPromise(promise: Promise<void>): void {
  inFlightStreams.add(promise);
  void promise.finally(() => {
    inFlightStreams.delete(promise);
  });
}

export function abortLocalStream(streamId: string, reason = "Cancelled by user"): boolean {
  const controller = activeControllers.get(streamId);
  if (!controller || controller.signal.aborted) {
    return false;
  }
  controller.abort(reason);
  return true;
}

export function abortAllLocalStreams(reason = "Server shutting down"): void {
  for (const [id, controller] of activeControllers.entries()) {
    if (!controller.signal.aborted) {
      controller.abort(reason);
    }
    logger.info({ streamId: id }, "Aborting active chat stream");
  }
}

/** Marks locally owned RUNNING streams INTERRUPTED during shutdown timeout so readers fail fast. */
export async function markActiveLocalStreamsInterrupted(): Promise<void> {
  const ids = [...activeControllers.keys()];
  if (ids.length === 0) return;
  await prisma.answerStream
    .updateMany({
      where: { id: { in: ids }, status: "RUNNING" },
      data: {
        status: "FAILED",
        ...NO_ANSWER_TEXT,
        errorCode: "INTERRUPTED",
        errorMessage: STREAM_INTERRUPTED_MESSAGE,
        expiresAt: expiresAtFromNow(),
      },
    })
    .catch(() => undefined);
  await Promise.allSettled(ids.map((id) => publishStreamTick(id)));
}

export async function waitForActiveStreams(timeoutMs = 55_000): Promise<boolean> {
  if (inFlightStreams.size === 0) return false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      Promise.allSettled([...inFlightStreams]).then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
