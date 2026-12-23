import net from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/env.js";
import {
  isDown,
  markDown,
  resetProviderHealth,
  startProviderHealthSync,
  stopProviderHealthSync,
  syncProviderHealthOnce,
} from "../src/lib/providerHealth.js";
import { closeValkey, connectValkey, valkey, valkeyKey } from "../src/lib/valkey.js";

async function getClosedPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate port")));
        return;
      }
      const { port } = addr;
      server.close(() => resolvePort(port));
    });
    server.on("error", reject);
  });
}

describe("Shared provider health via Valkey", () => {
  beforeEach(async () => {
    stopProviderHealthSync();
    resetProviderHealth();
    await connectValkey(valkey);
    await valkey.del(valkeyKey("health", "gemini"), valkeyKey("health", "openai"));
  });

  afterEach(async () => {
    stopProviderHealthSync();
    resetProviderHealth();
    await connectValkey(valkey);
    await valkey.del(valkeyKey("health", "gemini"), valkeyKey("health", "openai"));
  });

  afterAll(async () => {
    stopProviderHealthSync();
    await closeValkey(valkey);
  });

  it("writes remaining down time with PX to doclens:health:<provider> and keeps isDown synchronous", async () => {
    expect(isDown("gemini")).toBe(false);
    markDown("gemini", 30_000);
    expect(isDown("gemini")).toBe(true);

    await vi.waitFor(async () => {
      const pttl = await valkey.pttl(valkeyKey("health", "gemini"));
      expect(pttl).toBeGreaterThan(20_000);
      expect(pttl).toBeLessThanOrEqual(30_000);
    });
    expect(await valkey.pttl(valkeyKey("health", "openai"))).toBe(-2);
  });

  it("shares provider-down state with a second module instance using PTTL and resetProviderHealth clears local only", async () => {
    markDown("gemini", 25_000);
    await vi.waitFor(async () => {
      expect(await valkey.pttl(valkeyKey("health", "gemini"))).toBeGreaterThan(0);
    });

    vi.resetModules();
    const secondHealth = await import("../src/lib/providerHealth.js");
    const secondValkey = await import("../src/lib/valkey.js");
    try {
      await secondValkey.connectValkey();
      // Sync timer is NOT started at import.
      expect(secondHealth.isDown("gemini")).toBe(false);

      await secondHealth.syncProviderHealthOnce();
      expect(secondHealth.isDown("gemini")).toBe(true);
      expect(secondHealth.isDown("openai")).toBe(false);

      // resetProviderHealth clears local memory only; Valkey key remains until expiry.
      secondHealth.resetProviderHealth();
      expect(secondHealth.isDown("gemini")).toBe(false);
      expect(await valkey.pttl(valkeyKey("health", "gemini"))).toBeGreaterThan(0);

      // startProviderHealthSync performs an immediate sync and stopProviderHealthSync cleans up.
      secondHealth.startProviderHealthSync();
      await vi.waitFor(() => expect(secondHealth.isDown("gemini")).toBe(true));
      secondHealth.stopProviderHealthSync();
    } finally {
      secondHealth.stopProviderHealthSync();
      await secondValkey.closeValkey();
    }
  });

  it("only extends local down time when the shared PTTL is longer", async () => {
    const origNow = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(origNow);
    try {
      // Local down for 60 s; Valkey only has 5 s -> local must stay down at +30 s.
      markDown("openai", 60_000);
      await vi.waitFor(async () => {
        expect(await valkey.pttl(valkeyKey("health", "openai"))).toBeGreaterThan(0);
      });
      await valkey.set(valkeyKey("health", "openai"), "1", "PX", 5_000);
      await syncProviderHealthOnce();
      spy.mockReturnValue(origNow + 30_000);
      expect(isDown("openai")).toBe(true);

      // Local down for 5 s; Valkey has 60 s -> local must extend to stay down at +30 s.
      resetProviderHealth();
      spy.mockReturnValue(origNow);
      markDown("gemini", 5_000);
      await vi.waitFor(async () => {
        expect(await valkey.pttl(valkeyKey("health", "gemini"))).toBeGreaterThan(0);
      });
      await valkey.set(valkeyKey("health", "gemini"), "1", "PX", 60_000);
      await syncProviderHealthOnce();
      spy.mockReturnValue(origNow + 30_000);
      expect(isDown("gemini")).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps working synchronously with no unhandled rejection when Valkey is down", async () => {
    const closedPort = await getClosedPort();
    const origRedisUrl = env.REDIS_URL;
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);

    process.env.REDIS_URL = `redis://127.0.0.1:${closedPort}`;
    vi.resetModules();
    const isolatedEnv = await import("../src/env.js");
    const isolatedHealth = await import("../src/lib/providerHealth.js");
    const isolatedValkey = await import("../src/lib/valkey.js");
    try {
      expect(isolatedEnv.env.REDIS_URL).toBe(`redis://127.0.0.1:${closedPort}`);
      const start = Date.now();
      isolatedHealth.markDown("gemini", 10_000);
      expect(isolatedHealth.isDown("gemini")).toBe(true);
      await expect(isolatedHealth.syncProviderHealthOnce()).resolves.toBeUndefined();
      expect(Date.now() - start).toBeLessThan(2_000);
      expect(rejections).toHaveLength(0);
    } finally {
      isolatedHealth.stopProviderHealthSync();
      await isolatedValkey.closeValkey();
      process.env.REDIS_URL = origRedisUrl;
      process.off("unhandledRejection", onRejection);
    }
  });
});
