import { randomUUID } from "node:crypto";
import net from "node:net";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/env.js";
import { dispatchDueJobs, startDispatcher, stopDispatcher } from "../src/jobs/dispatcher.js";
import { claimJob, failJob } from "../src/jobs/jobLease.js";
import { closeQueues, DOCUMENTS_QUEUE, EXTRAS_QUEUE, QUEUE_PREFIX } from "../src/jobs/queue.js";
import { type QueueWorkersHandle, startQueueWorkers } from "../src/jobs/queueWorkers.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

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

describe("job dispatcher", () => {
  let userId: string;
  let redis: Redis;
  const handles: QueueWorkersHandle[] = [];

  const createJob = (type: "PROCESS_VERSION" | "KEY_DATES", data: { runAfter?: Date } = {}) =>
    prisma.job.create({ data: { type, userId, targetId: randomUUID(), ...data } });

  beforeEach(async () => {
    await resetDb();
    userId = (await signupUser("dispatch@example.com")).id;
    redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
    await redis.flushdb();
  });

  afterEach(async () => {
    await stopDispatcher();
    while (handles.length > 0) {
      await handles.pop()?.close(true);
    }
    await closeQueues();
    await redis.flushdb().catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
  });

  afterAll(async () => {
    await resetDb();
    await closeQueues();
    await prisma.$disconnect();
  });

  it("restores global concurrency caps and every waiting job after FLUSHDB", async () => {
    const docJob = await createJob("PROCESS_VERSION");
    const extraJob = await createJob("KEY_DATES");
    const deadJob = await createJob("KEY_DATES");
    await claimJob(deadJob.id);
    await prisma.job.update({
      where: { id: deadJob.id },
      data: { leaseUntil: new Date(Date.now() - 2_000) },
    });
    const activeJob = await createJob("KEY_DATES");
    await claimJob(activeJob.id);
    await createJob("KEY_DATES", { runAfter: new Date(Date.now() + 60_000) });
    const failedJob = await createJob("KEY_DATES");
    const failedClaim = await claimJob(failedJob.id);
    if (!failedClaim) {
      throw new Error("Expected to claim job for failure setup");
    }
    await failJob(failedClaim, "X");

    expect(await dispatchDueJobs({ documents: 2, extras: 3 })).toBe(3);

    const queueClient = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
    const docsQueue = new Queue(DOCUMENTS_QUEUE, {
      connection: queueClient,
      prefix: QUEUE_PREFIX,
      skipVersionCheck: true,
    });
    const extrasQueue = new Queue(EXTRAS_QUEUE, {
      connection: queueClient,
      prefix: QUEUE_PREFIX,
      skipVersionCheck: true,
    });
    try {
      expect(await docsQueue.getGlobalConcurrency()).toBe(2);
      expect(await extrasQueue.getGlobalConcurrency()).toBe(3);

      // Wipe only this test's Valkey DB number.
      const dbPath = new URL(env.REDIS_URL).pathname;
      expect(dbPath).toMatch(/^\/\d+$/);
      await redis.flushdb();

      expect(await docsQueue.getGlobalConcurrency()).toBeNull();
      expect(await extrasQueue.getGlobalConcurrency()).toBeNull();
      expect(await docsQueue.getWaitingCount()).toBe(0);
      expect(await extrasQueue.getWaitingCount()).toBe(0);

      const seen: string[] = [];
      const worker = await startQueueWorkers({
        globalLimits: { documents: 2, extras: 3 },
        run: async (id) => {
          seen.push(id);
        },
      });
      handles.push(worker);

      // Wipe again after workers started so recovery does not depend on startup.
      await redis.flushdb();
      expect(await docsQueue.getGlobalConcurrency()).toBeNull();

      expect(await dispatchDueJobs({ documents: 2, extras: 3 })).toBe(3);
      expect(await docsQueue.getGlobalConcurrency()).toBe(2);
      expect(await extrasQueue.getGlobalConcurrency()).toBe(3);

      await waitFor(() => seen.length === 3);
      expect(seen.sort()).toEqual([docJob.id, extraJob.id, deadJob.id].sort());
    } finally {
      await docsQueue.close();
      await extrasQueue.close();
      await queueClient.quit();
    }
  });

  it("runs immediately on startDispatcher, skips overlapping ticks, and stops cleanly", async () => {
    const job = await createJob("KEY_DATES");
    const seen: string[] = [];
    const worker = await startQueueWorkers({
      run: async (id) => {
        seen.push(id);
      },
    });
    handles.push(worker);

    startDispatcher({ intervalMs: 50 });
    // Calling dispatchDueJobs concurrently while startDispatcher's pass is running must not throw.
    const concurrentResult = await dispatchDueJobs();
    expect(concurrentResult).toBeGreaterThanOrEqual(0);
    await waitFor(() => seen.includes(job.id));
    await stopDispatcher();

    // After stop, adding a new job is not picked up automatically.
    const later = await createJob("KEY_DATES");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(seen).not.toContain(later.id);
  });

  it("does not throw when Valkey is unreachable", async () => {
    await createJob("PROCESS_VERSION");
    const closedPort = await getClosedPort();
    const originalUrl = process.env.REDIS_URL;
    vi.resetModules();
    process.env.REDIS_URL = `redis://127.0.0.1:${closedPort}`;
    try {
      const isolatedQueue = await import("../src/jobs/queue.js");
      const isolatedDispatcher = await import("../src/jobs/dispatcher.js");
      const started = Date.now();
      await expect(isolatedDispatcher.dispatchDueJobs()).resolves.toBe(0);
      expect(Date.now() - started).toBeLessThan(1_500);
      await isolatedDispatcher.stopDispatcher();
      await isolatedQueue.closeQueues();
    } finally {
      process.env.REDIS_URL = originalUrl;
      vi.resetModules();
    }
  });
});
