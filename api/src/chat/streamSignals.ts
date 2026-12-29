import type { Redis } from "ioredis";
import { env } from "../env.js";
import { createValkeyClient, valkey, valkeyKey } from "../lib/valkey.js";

// Valkey pub/sub carries ID-only wake/cancel pings: never document text, questions, or tokens.
export function streamTickChannel(streamId: string): string {
  return valkeyKey("stream", streamId);
}

export function streamCancelChannel(streamId: string): string {
  return valkeyKey("stream", "cancel", streamId);
}

type ChannelListener = () => void;

let subscriber: Redis | null = null;
const listeners = new Map<string, Set<ChannelListener>>();
let messageBound = false;

function ensureSubscriber(): Redis {
  if (!subscriber) {
    subscriber = createValkeyClient(env.REDIS_URL);
  }
  if (!messageBound) {
    messageBound = true;
    subscriber.on("message", (channel: string) => {
      const set = listeners.get(channel);
      if (!set) return;
      for (const listener of set) {
        listener();
      }
    });
  }
  return subscriber;
}

export async function publishStreamTick(streamId: string): Promise<void> {
  try {
    if (valkey.status === "ready") {
      await valkey.publish(streamTickChannel(streamId), "1");
    }
  } catch {
    // Valkey is optional: readers fall back to DB polling.
  }
}

export async function publishStreamCancel(streamId: string): Promise<void> {
  try {
    if (valkey.status === "ready") {
      await valkey.publish(streamCancelChannel(streamId), "1");
    }
  } catch {
    // Valkey is optional: the owning process also checks cancelRequested in Postgres on flush.
  }
}

/**
 * Subscribes to an ID-only Valkey channel. Returns an unsubscribe function.
 * Never throws when Valkey is down; callers rely on their DB poll timer as fallback.
 */
export async function subscribeStreamChannel(
  channel: string,
  listener: ChannelListener,
): Promise<() => void> {
  let set = listeners.get(channel);
  const firstForChannel = !set;
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
  }
  set.add(listener);

  const sub = ensureSubscriber();
  try {
    if (sub.status === "wait") {
      await sub.connect();
    }
    if (firstForChannel && sub.status === "ready") {
      await sub.subscribe(channel);
    }
  } catch {
    // Leave listener registered so if Valkey reconnects later, pings resume? No — safe to skip
    // subscription errors and rely on DB polling until next unsubscribe/subscribe.
  }

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const current = listeners.get(channel);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listeners.delete(channel);
      if (subscriber?.status === "ready") {
        void subscriber.unsubscribe(channel).catch(() => undefined);
      }
    }
  };
}

export async function closeStreamSignals(): Promise<void> {
  listeners.clear();
  const sub = subscriber;
  subscriber = null;
  messageBound = false;
  if (!sub) return;
  if (sub.status === "wait" || sub.status === "end") {
    sub.disconnect();
    return;
  }
  try {
    if (sub.status === "ready") {
      await sub.quit();
    }
  } catch {
    // Fall through to disconnect so shutdown never hangs.
  } finally {
    sub.disconnect();
  }
}
