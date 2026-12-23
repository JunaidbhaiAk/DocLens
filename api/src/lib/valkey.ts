import { Redis, type RedisOptions } from "ioredis";
import { env } from "../env.js";
import { logger } from "./logger.js";

export const VALKEY_PREFIX = "doclens:";

const CONNECT_TIMEOUT_MS = 500;
const COMMAND_TIMEOUT_MS = 500;
const MAX_RETRY_DELAY_MS = 2_000;

export function valkeyKey(...parts: string[]): string {
  return `${VALKEY_PREFIX}${parts.join(":")}`;
}

function extractSafeError(err: unknown): { errName: string; errCode?: string } {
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

export function createValkeyClient(url: string = env.REDIS_URL): Redis {
  const options: RedisOptions = {
    lazyConnect: true,
    // Fail fast when Valkey is down so callers fall back to in-process state immediately.
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
    connectTimeout: CONNECT_TIMEOUT_MS,
    commandTimeout: COMMAND_TIMEOUT_MS,
    retryStrategy: (times) => Math.min(times * 100, MAX_RETRY_DELAY_MS),
  };

  const client = new Redis(url, options);
  let unavailable = false;

  client.on("error", (err: unknown) => {
    if (unavailable) {
      return;
    }
    unavailable = true;
    // Log error name/code only: messages could include connection strings or credentials.
    logger.warn(extractSafeError(err), "Valkey unavailable; using in-process fallback");
  });

  client.on("ready", () => {
    if (!unavailable) {
      return;
    }
    unavailable = false;
    logger.info("Valkey connection restored");
  });

  return client;
}

export const valkey: Redis = createValkeyClient(env.REDIS_URL);

export async function connectValkey(client: Redis = valkey): Promise<void> {
  if (client.status !== "wait") {
    return;
  }
  try {
    await client.connect();
  } catch {
    // Error listener already logged once; retryStrategy keeps reconnecting in the background.
  }
}

export async function closeValkey(client: Redis = valkey): Promise<void> {
  if (client.status === "wait" || client.status === "end") {
    client.disconnect();
    return;
  }
  try {
    if (client.status === "ready") {
      await client.quit();
    }
  } catch {
    // Fall through to disconnect so shutdown never hangs on an unreachable Valkey.
  } finally {
    client.disconnect();
  }
}
