import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";

export const QUEUE_PREFIX = "doclens:bull";
export const DOCUMENTS_QUEUE = "documents";
export const EXTRAS_QUEUE = "extras";

export type QueueName = typeof DOCUMENTS_QUEUE | typeof EXTRAS_QUEUE;

export interface JobPayload {
  jobId: string;
}

const CONNECT_TIMEOUT_MS = 500;
const COMMAND_TIMEOUT_MS = 500;
const READY_WAIT_TIMEOUT_MS = 800;

interface ProducerState {
  client: Redis;
  queues: Record<QueueName, Queue<JobPayload>>;
  connectPromise: Promise<boolean> | null;
  inFlightCommands: number;
}

let producer: ProducerState | null = null;
// Module-scoped so recreating a dead producer client does not log repeatedly during one outage.
let producerUnavailable = false;

/** Log error name/code only: messages may include Redis URLs or credentials. */
export function extractSafeRedisError(err: unknown): { errName: string; errCode?: string } {
  const errName = err instanceof Error ? err.name : "Error";
  const maybeCode =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code: unknown }).code
      : undefined;
  if (typeof maybeCode === "string" && maybeCode.length > 0) {
    return { errName, errCode: maybeCode };
  }
  return { errName };
}

function setSocketRef(client: Redis, ref: boolean): void {
  const stream = (client as unknown as { stream?: { ref?: () => void; unref?: () => void } }).stream;
  if (!stream) {
    return;
  }
  if (ref) {
    stream.ref?.();
  } else {
    stream.unref?.();
  }
}

function markProducerUnavailable(err: unknown): void {
  if (producerUnavailable) {
    return;
  }
  producerUnavailable = true;
  logger.warn(extractSafeRedisError(err), "Valkey queue unavailable; dispatcher will retry");
}

function markProducerRestored(): void {
  if (!producerUnavailable) {
    return;
  }
  producerUnavailable = false;
  logger.info("Valkey queue connection restored");
}

function createProducerQueue(name: QueueName, client: Redis): Queue<JobPayload> {
  const queue = new Queue<JobPayload>(name, {
    connection: client,
    prefix: QUEUE_PREFIX,
    // Skip eager connect/INFO/meta writes so lazy creation and outages stay non-blocking.
    skipWaitingForReady: true,
    skipVersionCheck: true,
    skipMetasUpdate: true,
  });
  queue.on("error", (err: unknown) => markProducerUnavailable(err));
  return queue;
}

function getOrCreateProducer(): ProducerState {
  if (producer && producer.client.status !== "end" && producer.client.status !== "close") {
    return producer;
  }

  if (producer) {
    const stale = producer;
    producer = null;
    void Promise.allSettled([stale.queues.documents.close(), stale.queues.extras.close()]);
    stale.client.disconnect();
  }

  const client = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    // Fail fast when Valkey is down so uploads never stall; the dispatcher covers missed sends.
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
    connectTimeout: CONNECT_TIMEOUT_MS,
    commandTimeout: COMMAND_TIMEOUT_MS,
    // No background retry loop: avoids keeping tests alive with timers; next send reconnects.
    retryStrategy: () => null,
  });

  const state: ProducerState = {
    client,
    queues: {
      documents: createProducerQueue(DOCUMENTS_QUEUE, client),
      extras: createProducerQueue(EXTRAS_QUEUE, client),
    },
    connectPromise: null,
    inFlightCommands: 0,
  };

  client.on("error", (err: unknown) => markProducerUnavailable(err));
  client.on("connect", () => {
    if (state.inFlightCommands === 0) {
      setSocketRef(client, false);
    }
  });
  client.on("ready", () => {
    markProducerRestored();
    if (state.inFlightCommands === 0) {
      setSocketRef(client, false);
    }
  });

  producer = state;
  return state;
}

async function waitForReadyWithTimeout(client: Redis): Promise<boolean> {
  if (client.status === "ready") {
    return true;
  }
  if (client.status === "end" || client.status === "close") {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onReady: (() => void) | null = null;
  let onEnd: (() => void) | null = null;
  const readyPromise = new Promise<boolean>((resolve) => {
    onReady = () => resolve(true);
    onEnd = () => resolve(false);
    client.once("ready", onReady);
    client.once("end", onEnd);
    if (client.status === "wait") {
      client.connect().catch((err: unknown) => {
        markProducerUnavailable(err);
        resolve(false);
      });
    }
  });

  const timeoutPromise = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), READY_WAIT_TIMEOUT_MS);
    timer.unref?.();
  });

  try {
    return await Promise.race([readyPromise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (onReady) {
      client.off("ready", onReady);
    }
    if (onEnd) {
      client.off("end", onEnd);
    }
  }
}

/** Runs `fn` with a ready connection. Returns null instead of throwing when Valkey is unavailable. */
export async function withProducer<T>(fn: (state: ProducerState) => Promise<T>): Promise<T | null> {
  const state = getOrCreateProducer();
  state.inFlightCommands += 1;
  setSocketRef(state.client, true);

  try {
    if (state.client.status !== "ready") {
      if (!state.connectPromise) {
        state.connectPromise = waitForReadyWithTimeout(state.client).finally(() => {
          state.connectPromise = null;
        });
      }
      const ready = await state.connectPromise;
      if (!ready) {
        markProducerUnavailable(new Error("Valkey connection timed out"));
        return null;
      }
    }
    const result = await fn(state);
    markProducerRestored();
    return result;
  } catch (err) {
    markProducerUnavailable(err);
    return null;
  } finally {
    state.inFlightCommands -= 1;
    if (state.inFlightCommands === 0) {
      setSocketRef(state.client, false);
    }
  }
}

export async function closeQueues(): Promise<void> {
  const current = producer;
  producer = null;
  if (!current) {
    return;
  }

  await Promise.allSettled([current.queues.documents.close(), current.queues.extras.close()]);
  if (current.client.status === "wait" || current.client.status === "end") {
    current.client.disconnect();
    return;
  }
  try {
    if (current.client.status === "ready") {
      await current.client.quit();
    }
  } catch {
    // Fall through to disconnect so shutdown never hangs on an unreachable Valkey.
  } finally {
    current.client.disconnect();
  }
}
