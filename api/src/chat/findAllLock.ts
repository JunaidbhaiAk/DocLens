import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { valkey, valkeyKey } from "../lib/valkey.js";

/** Shared lock lease settings. An object so tests can shorten expiry and renewal. */
export const FIND_ALL_LOCK = {
  ttlMs: 120_000,
  renewIntervalMs: 30_000,
};

const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export interface FindAllLease {
  readonly userId: string;
  readonly token: string;
  readonly key: string;
  readonly heldInValkey: boolean;
  release(): Promise<void>;
}

export interface FindAllLocker {
  acquire(userId: string): Promise<FindAllLease | null>;
  release(lease: FindAllLease): Promise<void>;
}

export function createFindAllLock(client: Redis = valkey): FindAllLocker {
  // Always held alongside Valkey so concurrent scans stay blocked in-process when Valkey is down.
  const running = new Set<string>();

  async function acquire(userId: string): Promise<FindAllLease | null> {
    if (running.has(userId)) {
      return null;
    }
    running.add(userId);

    const key = valkeyKey("lock", "findall", userId);
    const token = randomBytes(32).toString("hex");
    const ttlMs = FIND_ALL_LOCK.ttlMs;
    const renewIntervalMs = FIND_ALL_LOCK.renewIntervalMs;

    let heldInValkey = false;
    try {
      const reply = await client.set(key, token, "PX", ttlMs, "NX");
      if (reply !== "OK") {
        running.delete(userId);
        return null;
      }
      heldInValkey = true;
    } catch {
      // Valkey is unavailable: keep the in-process lock so scans remain serialized here.
    }

    let released = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    const stopTimer = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    if (heldInValkey) {
      timer = setInterval(() => {
        if (released) {
          stopTimer();
          return;
        }
        void client
          .eval(RENEW_SCRIPT, 1, key, token, String(ttlMs))
          .then((result) => {
            if (result === 0) {
              stopTimer();
            }
          })
          .catch(() => {
            // Renewal failed (Valkey blip): keep scanning and try again next tick.
          });
      }, renewIntervalMs);
      timer.unref();
    }

    const release = async (): Promise<void> => {
      if (released) {
        return;
      }
      released = true;
      stopTimer();
      running.delete(userId);
      // Also after a failed SET: Valkey may have stored the key although its reply came too late.
      try {
        await client.eval(RELEASE_SCRIPT, 1, key, token);
      } catch {
        // Release must never throw; the PX expiry clears the key if Valkey dropped.
      }
    };

    return { userId, token, key, heldInValkey, release };
  }

  async function release(lease: FindAllLease): Promise<void> {
    await lease.release();
  }

  return { acquire, release };
}

const defaultLock = createFindAllLock(valkey);

export const tryAcquireFindAll = defaultLock.acquire;
export const releaseFindAll = defaultLock.release;
