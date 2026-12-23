import {
  MemoryStore,
  type ClientRateLimitInfo,
  type IncrementResponse,
  type Options,
  type Store,
} from "express-rate-limit";
import type { Redis } from "ioredis";
import { RedisStore, type RedisReply } from "rate-limit-redis";

/**
 * Counts in Valkey when reachable and falls back to process memory on any failure (boot or later).
 * Initializes RedisStore lazily so importing app modules never opens a socket or rejects at boot.
 */
export class FallbackRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = false;
  private readonly client: Redis;
  private readonly redisStore: RedisStore;
  private readonly memoryStore = new MemoryStore();
  private initOptions: Options | undefined;
  private redisInitialized = false;
  private initPromise: Promise<boolean> | null = null;

  constructor(client: Redis, prefix: string) {
    this.client = client;
    this.prefix = prefix;
    this.redisStore = new RedisStore({
      prefix,
      sendCommand: (...args: string[]) => {
        const [command, ...rest] = args;
        if (!command) {
          return Promise.reject(new Error("Empty Redis command"));
        }
        return this.client.call(command, ...rest) as Promise<RedisReply>;
      },
    });
  }

  init(options: Options): void {
    this.initOptions = options;
    this.memoryStore.init(options);
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    if (await this.ensureRedisReady()) {
      try {
        return await this.redisStore.get(key);
      } catch {
        // Fall back to process memory so reads never return 500 when Valkey drops.
      }
    }
    return this.memoryStore.get(key);
  }

  async increment(key: string): Promise<IncrementResponse> {
    if (await this.ensureRedisReady()) {
      try {
        return await this.redisStore.increment(key);
      } catch {
        // Fall back to process memory so limits stay enforced without locking users out or returning 500.
      }
    }
    return this.memoryStore.increment(key);
  }

  async decrement(key: string): Promise<void> {
    if (await this.ensureRedisReady()) {
      try {
        await this.redisStore.decrement(key);
        return;
      } catch {
        // Mirror decrement into memory when Valkey fails.
      }
    }
    await this.memoryStore.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    await this.memoryStore.resetKey(key);
    if (await this.ensureRedisReady()) {
      try {
        await this.redisStore.resetKey(key);
      } catch {
        // Ignore Valkey errors on best-effort key resets.
      }
    }
  }

  private async ensureRedisReady(): Promise<boolean> {
    if (this.client.status === "wait") {
      void this.client.connect().catch(() => undefined);
      return false;
    }
    if (this.client.status !== "ready") {
      return false;
    }
    if (this.redisInitialized) {
      return true;
    }
    if (!this.initOptions) {
      return false;
    }
    if (!this.initPromise) {
      const options = this.initOptions;
      this.initPromise = this.redisStore
        .init(options)
        .then(() => {
          this.redisInitialized = true;
          return true;
        })
        .catch(() => false)
        .finally(() => {
          this.initPromise = null;
        });
    }
    return this.initPromise;
  }
}
