import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFindAllLock, FIND_ALL_LOCK } from "../src/chat/findAllLock.js";
import { env } from "../src/env.js";
import { closeValkey, connectValkey, createValkeyClient, valkey, valkeyKey } from "../src/lib/valkey.js";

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

describe("Find all shared Valkey lock", () => {
  const origLock = { ...FIND_ALL_LOCK };
  const extraClients: Array<typeof valkey> = [];
  const createdKeys: string[] = [];

  beforeEach(async () => {
    Object.assign(FIND_ALL_LOCK, origLock);
    await connectValkey(valkey);
  });

  afterEach(async () => {
    Object.assign(FIND_ALL_LOCK, origLock);
    if (createdKeys.length > 0) {
      await valkey.del(...createdKeys.splice(0)).catch(() => undefined);
    }
  });

  afterAll(async () => {
    for (const c of extraClients) {
      await closeValkey(c);
    }
    await closeValkey(valkey);
  });

  it("frees the user when Valkey stored the lock but its reply came too late", async () => {
    const userId = `user-${randomUUID()}`;
    const key = valkeyKey("lock", "findall", userId);
    createdKeys.push(key);
    const slow = createValkeyClient(env.REDIS_URL);
    extraClients.push(slow);
    await connectValkey(slow);
    const realSet = slow.set.bind(slow) as (...args: unknown[]) => Promise<unknown>;
    slow.set = (async (...args: unknown[]) => {
      await realSet(...args);
      throw new Error("Command timed out");
    }) as typeof slow.set;

    const lock = createFindAllLock(slow);
    const lease = await lock.acquire(userId);
    expect(lease).not.toBeNull();
    expect(await valkey.exists(key)).toBe(1);
    await lease?.release();
    expect(await valkey.exists(key)).toBe(0);
  });

  it("excludes two lock owners across separate instances and sets doclens: key with PX 120000", async () => {
    const userId = `user-${randomUUID()}`;
    const otherUserId = `user-${randomUUID()}`;
    createdKeys.push(valkeyKey("lock", "findall", userId), valkeyKey("lock", "findall", otherUserId));

    const clientA = createValkeyClient(env.REDIS_URL);
    const clientB = createValkeyClient(env.REDIS_URL);
    extraClients.push(clientA, clientB);
    await Promise.all([connectValkey(clientA), connectValkey(clientB)]);

    const lockA = createFindAllLock(clientA);
    const lockB = createFindAllLock(clientB);

    const leaseA = await lockA.acquire(userId);
    expect(leaseA).not.toBeNull();
    expect(leaseA?.heldInValkey).toBe(true);
    expect(leaseA?.key).toBe(`doclens:lock:findall:${userId}`);
    expect(leaseA?.token).toMatch(/^[0-9a-f]{64}$/);

    const pttl = await clientA.pttl(leaseA!.key);
    expect(pttl).toBeGreaterThan(100_000);
    expect(pttl).toBeLessThanOrEqual(120_000);

    // Same user blocked in both instances; different user allowed.
    expect(await lockA.acquire(userId)).toBeNull();
    expect(await lockB.acquire(userId)).toBeNull();

    const otherLease = await lockB.acquire(otherUserId);
    expect(otherLease).not.toBeNull();
    await otherLease!.release();

    await leaseA!.release();
    expect(await clientA.get(leaseA!.key)).toBeNull();

    const reacquired = await lockB.acquire(userId);
    expect(reacquired).not.toBeNull();
    await reacquired!.release();
  });

  it("prevents a foreign or expired lease from releasing another owner's lock", async () => {
    const userId = `user-${randomUUID()}`;
    const key = valkeyKey("lock", "findall", userId);
    createdKeys.push(key);

    const clientA = createValkeyClient(env.REDIS_URL);
    const clientB = createValkeyClient(env.REDIS_URL);
    extraClients.push(clientA, clientB);
    await Promise.all([connectValkey(clientA), connectValkey(clientB)]);

    const lockA = createFindAllLock(clientA);
    const lockB = createFindAllLock(clientB);

    // Foreign overwrite cannot be released by leaseA.
    const leaseA = await lockA.acquire(userId);
    expect(leaseA).not.toBeNull();
    await clientA.set(key, "foreign-owner-token", "PX", 30_000);
    await leaseA!.release();
    expect(await clientA.get(key)).toBe("foreign-owner-token");
    await clientA.del(key);

    // Expired lease cannot release a newly acquired lease B.
    FIND_ALL_LOCK.ttlMs = 150;
    FIND_ALL_LOCK.renewIntervalMs = 10_000;
    const shortLease = await lockA.acquire(userId);
    expect(shortLease).not.toBeNull();
    await sleep(250);

    FIND_ALL_LOCK.ttlMs = 30_000;
    const newLease = await lockB.acquire(userId);
    expect(newLease).not.toBeNull();
    await shortLease!.release();
    expect(await clientB.get(key)).toBe(newLease!.token);
    expect(await lockA.acquire(userId)).toBeNull();
    await newLease!.release();
  });

  it("renews the lease while held and stops renewing on release", async () => {
    const userId = `user-${randomUUID()}`;
    const key = valkeyKey("lock", "findall", userId);
    createdKeys.push(key);

    FIND_ALL_LOCK.ttlMs = 300;
    FIND_ALL_LOCK.renewIntervalMs = 80;

    const client = createValkeyClient(env.REDIS_URL);
    extraClients.push(client);
    await connectValkey(client);

    const lock = createFindAllLock(client);
    const lease = await lock.acquire(userId);
    expect(lease).not.toBeNull();

    // Wait longer than initial ttlMs: renewal keeps the key alive.
    await sleep(450);
    expect(await client.get(key)).toBe(lease!.token);
    expect(await client.pttl(key)).toBeGreaterThan(0);

    await lease!.release();
    expect(await client.get(key)).toBeNull();
    await sleep(200);
    expect(await client.get(key)).toBeNull();
  });

  it("continues safely when Valkey drops during lease renewal and release never throws", async () => {
    const redisUrl = new URL(env.REDIS_URL);
    const dbIndex = redisUrl.pathname.slice(1) || "0";
    const sockets = new Set<net.Socket>();
    const proxy = net.createServer((downstream) => {
      const upstream = net.createConnection({
        host: redisUrl.hostname,
        port: Number(redisUrl.port || "6379"),
      });
      sockets.add(downstream);
      sockets.add(upstream);
      const cleanup = () => {
        sockets.delete(downstream);
        sockets.delete(upstream);
        downstream.destroy();
        upstream.destroy();
      };
      downstream.on("error", cleanup);
      upstream.on("error", cleanup);
      downstream.on("close", cleanup);
      upstream.on("close", cleanup);
      downstream.pipe(upstream);
      upstream.pipe(downstream);
    });
    const proxyPort = await new Promise<number>((res, rej) => {
      proxy.listen(0, "127.0.0.1", () => {
        const addr = proxy.address();
        if (!addr || typeof addr === "string") rej(new Error("Bad proxy addr"));
        else res(addr.port);
      });
      proxy.on("error", rej);
    });

    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);

    FIND_ALL_LOCK.ttlMs = 5_000;
    FIND_ALL_LOCK.renewIntervalMs = 60;
    const proxiedClient = createValkeyClient(`redis://127.0.0.1:${proxyPort}/${dbIndex}`);
    extraClients.push(proxiedClient);
    const userId = `user-${randomUUID()}`;
    createdKeys.push(valkeyKey("lock", "findall", userId));

    try {
      await connectValkey(proxiedClient);
      const lock = createFindAllLock(proxiedClient);
      const lease = await lock.acquire(userId);
      expect(lease?.heldInValkey).toBe(true);

      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((res) => proxy.close(() => res()));

      // Let several renewal ticks fail against the closed proxy.
      await sleep(220);
      expect(await lock.acquire(userId)).toBeNull();
      await expect(lease!.release()).resolves.toBeUndefined();
      expect(rejections).toHaveLength(0);
    } finally {
      for (const s of sockets) s.destroy();
      if (proxy.listening) {
        proxy.close();
      }
      process.off("unhandledRejection", onRejection);
    }
  });

  it("falls back to in-process lock when Valkey is down and release never throws", async () => {
    const closedPort = await getClosedPort();
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);

    const brokenClient = createValkeyClient(`redis://127.0.0.1:${closedPort}`);
    extraClients.push(brokenClient);
    const lock = createFindAllLock(brokenClient);
    const userId = `user-${randomUUID()}`;

    try {
      const start = Date.now();
      const lease = await lock.acquire(userId);
      expect(lease).not.toBeNull();
      expect(lease?.heldInValkey).toBe(false);
      // Same process stays locked even without Valkey.
      expect(await lock.acquire(userId)).toBeNull();
      // Different user is still allowed.
      const other = await lock.acquire(`other-${userId}`);
      expect(other).not.toBeNull();

      await expect(lease!.release()).resolves.toBeUndefined();
      await expect(other!.release()).resolves.toBeUndefined();
      // After release, same user can acquire again.
      const again = await lock.acquire(userId);
      expect(again).not.toBeNull();
      await expect(again!.release()).resolves.toBeUndefined();

      expect(Date.now() - start).toBeLessThan(2_000);
      expect(rejections).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("exits cleanly when a process imports app.ts", async () => {
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "-e", 'import "./src/app.js";'],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATABASE_URL: env.DATABASE_URL,
            S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID,
            S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY,
            REDIS_URL: env.REDIS_URL,
          },
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      let stderr = "";
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      const timeout = setTimeout(() => {
        child.kill();
        rejectExit(new Error(`Importing app.ts hung process: ${stderr}`));
      }, 60_000);
      child.once("exit", (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          rejectExit(new Error(`Child exited with ${code}: ${stderr}`));
          return;
        }
        resolveExit(code);
      });
    });

    expect(exitCode).toBe(0);
  }, 90_000);
});
