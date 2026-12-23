import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createShutdownHandler, type WorkerShutdownDeps } from "../src/worker.js";
import {
  isHeartbeatHealthy,
  WORKER_HEARTBEAT_MAX_AGE_MS,
  WORKER_HEARTBEAT_PATH,
} from "../src/workerHealth.js";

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

async function waitForFile(filePath: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isHeartbeatHealthy(filePath, WORKER_HEARTBEAT_MAX_AGE_MS)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Heartbeat file did not become healthy within ${timeoutMs}ms`);
}

function makeDeps(overrides: Partial<WorkerShutdownDeps> = {}) {
  const calls: string[] = [];
  const exitCodes: number[] = [];
  const deps: WorkerShutdownDeps = {
    stopHourlyCleanup: () => void calls.push("stopHourlyCleanup"),
    stopDispatcher: async () => void calls.push("stopDispatcher"),
    drainWorkers: async () => void calls.push("drainWorkers"),
    cancelWorkers: () => void calls.push("cancelWorkers"),
    closeWorkers: async (force) => void calls.push(`closeWorkers:${force}`),
    stopProviderHealthSync: () => void calls.push("stopProviderHealthSync"),
    stopHeartbeat: () => void calls.push("stopHeartbeat"),
    closeQueues: async () => void calls.push("closeQueues"),
    closeValkey: async () => void calls.push("closeValkey"),
    disconnectDb: async () => void calls.push("disconnectDb"),
    exit: (code) => void exitCodes.push(code),
    graceMs: 200,
    heartbeatPath: path.join(os.tmpdir(), "doclens-nonexistent-test.heartbeat"),
    ...overrides,
  };
  return { deps, calls, exitCodes };
}

describe("workerHealth and worker shutdown", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "doclens-health-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    await rm(WORKER_HEARTBEAT_PATH, { force: true });
  });

  it("reports missing, stale, and fresh heartbeat files accurately", async () => {
    const filePath = path.join(tempDir, "worker.heartbeat");
    expect(isHeartbeatHealthy(filePath)).toBe(false);

    await writeFile(filePath, "ok", "utf8");
    expect(isHeartbeatHealthy(filePath)).toBe(true);

    const stale = new Date(Date.now() - WORKER_HEARTBEAT_MAX_AGE_MS - 1_000);
    await utimes(filePath, stale, stale);
    expect(isHeartbeatHealthy(filePath)).toBe(false);
  });

  it("exits 1 when heartbeat is missing and 0 when fresh via CLI script", async () => {
    await rm(WORKER_HEARTBEAT_PATH, { force: true });
    const missingExit = await execFileAsync(process.execPath, ["--import", "tsx", "src/workerHealth.ts"], {
      cwd: process.cwd(),
      timeout: 20_000,
    }).then(
      () => 0,
      (err: { code?: number }) => err.code ?? 1,
    );
    expect(missingExit).toBe(1);

    await writeFile(WORKER_HEARTBEAT_PATH, String(Date.now()), "utf8");
    const freshExit = await execFileAsync(process.execPath, ["--import", "tsx", "src/workerHealth.ts"], {
      cwd: process.cwd(),
      timeout: 4_000,
    }).then(
      () => 0,
      (err: { code?: number }) => err.code ?? 1,
    );
    expect(freshExit).toBe(0);
  });

  it("shuts down in order and keeps Postgres open until active jobs drain", async () => {
    const { deps, calls, exitCodes } = makeDeps();
    const shutdown = createShutdownHandler(deps);

    await shutdown("SIGTERM");

    expect(calls).toEqual([
      "stopHourlyCleanup",
      "stopDispatcher",
      "drainWorkers",
      "closeWorkers:true",
      "stopProviderHealthSync",
      "stopHeartbeat",
      "closeQueues",
      "closeValkey",
      "disconnectDb",
    ]);
    expect(exitCodes).toEqual([0]);
  });

  it("aborts running jobs after grace period and exits immediately on a second signal", async () => {
    let releaseDrain: (() => void) | undefined;
    const { deps, calls, exitCodes } = makeDeps({
      graceMs: 80,
      drainWorkers: () =>
        new Promise<void>((resolve) => {
          releaseDrain = resolve;
          calls.push("drainWorkers");
        }),
    });
    const shutdown = createShutdownHandler(deps);

    await shutdown("SIGTERM");
    expect(calls).toContain("cancelWorkers");
    expect(calls.indexOf("cancelWorkers")).toBeLessThan(calls.indexOf("disconnectDb"));
    expect(exitCodes).toEqual([1]);
    releaseDrain?.();

    const second = makeDeps({
      graceMs: 10_000,
      drainWorkers: () =>
        new Promise<void>((resolve) => {
          calls.push("secondDrain");
          setTimeout(resolve, 10_000).unref();
        }),
    });
    const shutdown2 = createShutdownHandler(second.deps);
    const pending = shutdown2("SIGINT");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await shutdown2("SIGINT");
    expect(second.exitCodes).toEqual([1]);
    // Avoid waiting for the long timer.
    void pending;
  });

  it("starts worker.ts as a child process, stays healthy without Valkey, and stops cleanly", async () => {
    const closedPort = await getClosedPort();
    const script = `
      const { startWorker } = await import("./src/worker.ts");
      const { shutdown } = await startWorker();
      process.send?.({ event: "started" });
      process.on("message", (msg) => {
        if (msg === "shutdown") {
          void shutdown("SIGTERM");
        }
      });
    `;

    const child = spawn(process.execPath, ["--import", "tsx", "-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, REDIS_URL: `redis://127.0.0.1:${closedPort}` },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Worker did not start. stderr: ${stderr}`)), 60_000);
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Worker exited early with code ${code}. stderr: ${stderr}`));
        });
        child.on("message", (msg) => {
          if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "started") {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      await waitForFile(WORKER_HEARTBEAT_PATH, 10_000);

      const healthExit = await execFileAsync(process.execPath, ["--import", "tsx", "src/workerHealth.ts"], {
        cwd: process.cwd(),
        timeout: 4_000,
      }).then(
        () => 0,
        (err: { code?: number }) => err.code ?? 1,
      );
      expect(healthExit).toBe(0);

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Worker did not stop cleanly")), 10_000);
        child.once("exit", (code) => {
          clearTimeout(timer);
          resolve(code);
        });
        child.send("shutdown");
      });

      expect(exitCode).toBe(0);
      expect(isHeartbeatHealthy(WORKER_HEARTBEAT_PATH)).toBe(false);
    } finally {
      if (child.exitCode === null) {
        child.kill();
      }
    }
  }, 120_000);
});
