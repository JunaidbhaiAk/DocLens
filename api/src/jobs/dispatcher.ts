import { logger } from "../lib/logger.js";
import { findJobsToDispatch } from "./jobLease.js";
import {
  ensureGlobalConcurrency,
  type GlobalConcurrencyLimits,
  tryNotifyJob,
} from "./queue.js";

export const DISPATCH_INTERVAL_MS = 15_000;
const DISPATCH_BATCH_SIZE = 200;

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<number> | null = null;
let activeLimits: GlobalConcurrencyLimits | undefined;
let dbOutageLogged = false;

async function runDispatchPass(limits?: GlobalConcurrencyLimits): Promise<number> {
  try {
    // Restore global concurrency caps stored in Valkey in case it was wiped or restarted.
    await ensureGlobalConcurrency(limits);

    const jobs = await findJobsToDispatch(DISPATCH_BATCH_SIZE);
    if (dbOutageLogged) {
      dbOutageLogged = false;
      logger.info("Dispatcher Postgres connection restored");
    }

    let sent = 0;
    for (const job of jobs) {
      const ok = await tryNotifyJob(job);
      if (!ok) {
        // Valkey is unreachable; stop now instead of paying the timeout on every row.
        break;
      }
      sent += 1;
    }
    return sent;
  } catch (err) {
    if (!dbOutageLogged) {
      dbOutageLogged = true;
      const errName = err instanceof Error ? err.name : "Error";
      logger.warn({ errName }, "Dispatcher failed to read due jobs; will retry");
    }
    return 0;
  }
}

/** Sends due and expired-lease jobs from Postgres to BullMQ. Never overlaps, never throws. */
export async function dispatchDueJobs(limits?: GlobalConcurrencyLimits): Promise<number> {
  if (inFlight) {
    return 0;
  }
  const pass = runDispatchPass(limits ?? activeLimits);
  inFlight = pass;
  try {
    return await pass;
  } finally {
    inFlight = null;
  }
}

export function startDispatcher(options?: {
  intervalMs?: number;
  limits?: GlobalConcurrencyLimits;
}): void {
  if (timer) {
    return;
  }
  activeLimits = options?.limits;
  void dispatchDueJobs(activeLimits);
  timer = setInterval(() => {
    void dispatchDueJobs(activeLimits);
  }, options?.intervalMs ?? DISPATCH_INTERVAL_MS);
  timer.unref();
}

export async function stopDispatcher(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  activeLimits = undefined;
  if (inFlight) {
    await inFlight;
  }
}
