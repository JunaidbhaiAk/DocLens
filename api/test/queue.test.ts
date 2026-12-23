import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { promisify } from "node:util";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/env.js";
import {
  bullJobIdFor,
  closeQueues,
  DOCUMENTS_QUEUE,
  EXTRAS_QUEUE,
  notifyJob,
  QUEUE_PREFIX,
} from "../src/jobs/queue.js";
import { type QueueWorkersHandle, startQueueWorkers } from "../src/jobs/queueWorkers.js";

const execFileAsync = promisify(execFile);

async function getClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not determine ephemeral port")));
        return;
      }
      server.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
    server.on("error", reject);
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

function createTestRedis(): Redis {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
}

function makeDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("BullMQ queue and workers", () => {
  let redis: Redis;
  const handles: QueueWorkersHandle[] = [];

  beforeEach(async () => {
    redis = createTestRedis();
    await redis.flushdb();
  });

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()?.close(true);
    }
    await closeQueues();
    await redis.flushdb().catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
  });

  afterAll(async () => {
    await closeQueues();
  });

  it("formats BullMQ job ids per run and per expired lease", () => {
    const id = randomUUID();
    const runAfter = new Date(1_700_000_000_123);
    const leaseUntil = new Date(1_700_000_050_456);
    expect(bullJobIdFor({ id, runAfter: null })).toBe(`${id}-0`);
    expect(bullJobIdFor({ id, runAfter })).toBe(`${id}-${runAfter.getTime()}`);
    expect(bullJobIdFor({ id, runAfter: null, leaseUntil })).toBe(
      `${id}-lease-${leaseUntil.getTime()}`,
    );
  });

  it("stores only jobId in the payload and deduplicates 5 sends of the same due job", async () => {
    const jobId = randomUUID();
    const queueClient = createTestRedis();
    const docsQueue = new Queue(DOCUMENTS_QUEUE, {
      connection: queueClient,
      prefix: QUEUE_PREFIX,
      skipVersionCheck: true,
    });
    try {
      for (let i = 0; i < 5; i++) {
        await notifyJob({ id: jobId, type: "PROCESS_VERSION", runAfter: null });
      }
      const waiting = await docsQueue.getWaiting();
      expect(waiting).toHaveLength(1);
      expect(waiting[0]?.data).toEqual({ jobId });
      expect(waiting[0]?.opts.attempts).toBe(1);
      expect(waiting[0]?.opts.removeOnComplete).toBe(true);
      expect(waiting[0]?.opts.removeOnFail).toBe(true);

      const seen: string[] = [];
      const worker = await startQueueWorkers({
        run: async (id) => {
          seen.push(id);
        },
      });
      handles.push(worker);
      await waitFor(() => seen.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(seen).toEqual([jobId]);
    } finally {
      await docsQueue.close();
      await queueClient.quit();
    }
  });

  it("delivers a job re-queued with a delay from inside its own active run", async () => {
    const jobId = randomUUID();
    const runs: number[] = [];
    const secondStarted = makeDeferred();

    const worker = await startQueueWorkers({
      run: async (id) => {
        if (id !== jobId) {
          return;
        }
        runs.push(Date.now());
        if (runs.length === 1) {
          await notifyJob({
            id: jobId,
            type: "PROCESS_VERSION",
            runAfter: new Date(Date.now() + 250),
          });
          // Stay active long enough that the first BullMQ message still exists during re-queue.
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          secondStarted.resolve();
        }
      },
    });
    handles.push(worker);

    await notifyJob({ id: jobId, type: "PROCESS_VERSION", runAfter: null });
    await secondStarted.promise;

    expect(runs).toHaveLength(2);
    expect((runs[1] ?? 0) - (runs[0] ?? 0)).toBeGreaterThanOrEqual(200);
  });

  it("enforces global concurrency across two worker sets", async () => {
    let active = 0;
    let peak = 0;
    const finished = new Set<string>();
    const total = 6;
    const run = async (id: string) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 150));
      active -= 1;
      finished.add(id);
    };

    const setA = await startQueueWorkers({
      run,
      concurrency: { documents: 3, extras: 3 },
      globalLimits: { documents: 2, extras: 2 },
    });
    const setB = await startQueueWorkers({
      run,
      concurrency: { documents: 3, extras: 3 },
      globalLimits: { documents: 2, extras: 2 },
    });
    handles.push(setA, setB);

    const queueClient = createTestRedis();
    const docsQueue = new Queue(DOCUMENTS_QUEUE, {
      connection: queueClient,
      prefix: QUEUE_PREFIX,
      skipVersionCheck: true,
    });
    try {
      expect(await docsQueue.getGlobalConcurrency()).toBe(2);
    } finally {
      await docsQueue.close();
      await queueClient.quit();
    }

    for (let i = 0; i < total; i++) {
      await notifyJob({ id: randomUUID(), type: "PROCESS_VERSION", runAfter: null });
    }
    await waitFor(() => finished.size === total);
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBe(2);
  });

  it("does not let an extras backlog hold up a document", async () => {
    const releaseExtras = makeDeferred();
    let activeExtras = 0;
    let docFinished = false;
    const docId = randomUUID();

    const worker = await startQueueWorkers({
      concurrency: { documents: 1, extras: 2 },
      run: async (id) => {
        if (id === docId) {
          docFinished = true;
          return;
        }
        activeExtras += 1;
        await releaseExtras.promise;
        activeExtras -= 1;
      },
    });
    handles.push(worker);

    for (let i = 0; i < 6; i++) {
      await notifyJob({ id: randomUUID(), type: "KEY_DATES", runAfter: null });
    }
    await waitFor(() => activeExtras === 2);

    const started = Date.now();
    await notifyJob({ id: docId, type: "PROCESS_VERSION", runAfter: null });
    await waitFor(() => docFinished, 3_000);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(activeExtras).toBe(2);

    releaseExtras.resolve();
    const queueClient = createTestRedis();
    const extrasQueue = new Queue(EXTRAS_QUEUE, {
      connection: queueClient,
      prefix: QUEUE_PREFIX,
      skipVersionCheck: true,
    });
    try {
      await waitFor(async () => (await extrasQueue.getJobCountByTypes("waiting", "active")) === 0);
    } finally {
      await extrasQueue.close();
      await queueClient.quit();
    }
  });

  it("returns quickly without throwing when Valkey is unreachable", async () => {
    const closedPort = await getClosedPort();
    const originalUrl = process.env.REDIS_URL;
    vi.resetModules();
    process.env.REDIS_URL = `redis://127.0.0.1:${closedPort}`;
    try {
      const isolated = await import("../src/jobs/queue.js");
      const started = Date.now();
      await expect(
        isolated.notifyJob({ id: randomUUID(), type: "PROCESS_VERSION", runAfter: null }),
      ).resolves.toBeUndefined();
      expect(Date.now() - started).toBeLessThan(1_500);
      await isolated.closeQueues();
    } finally {
      process.env.REDIS_URL = originalUrl;
      vi.resetModules();
    }
  });

  it("lets Node exit cleanly after importing app.ts and after notifyJob without close", async () => {
    const tsxBin = process.execPath;
    const childEnv = { ...process.env, NODE_ENV: "test" };

    const appRun = await execFileAsync(
      tsxBin,
      ["--import", "tsx", "-e", "await import('./src/app.ts');"],
      { cwd: process.cwd(), env: childEnv, timeout: 40_000 },
    );
    expect(appRun.stderr).not.toContain("UnhandledPromiseRejection");

    const jobId = randomUUID();
    const notifyRun = await execFileAsync(
      tsxBin,
      [
        "--import",
        "tsx",
        "-e",
        `const { notifyJob } = await import('./src/jobs/queue.ts');
         await notifyJob({ id: '${jobId}', type: 'KEY_DATES', runAfter: null });`,
      ],
      { cwd: process.cwd(), env: childEnv, timeout: 40_000 },
    );
    expect(notifyRun.stderr).not.toContain("UnhandledPromiseRejection");
  }, 90_000);
});
