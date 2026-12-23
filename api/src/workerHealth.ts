import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WORKER_HEARTBEAT_PATH = path.join(os.tmpdir(), "doclens-worker.heartbeat");
export const WORKER_HEARTBEAT_INTERVAL_MS = 5_000;
// Leaves headroom for a long synchronous PDF parse (a few seconds of blocked event loop).
export const WORKER_HEARTBEAT_MAX_AGE_MS = 30_000;

/**
 * Checks whether the worker heartbeat file was refreshed recently. Kept free of env/DB imports so
 * the container health check script (`node dist/workerHealth.js`) finishes well within 4 s.
 */
export function isHeartbeatHealthy(
  heartbeatPath: string = WORKER_HEARTBEAT_PATH,
  maxAgeMs: number = WORKER_HEARTBEAT_MAX_AGE_MS,
  nowMs: number = Date.now(),
): boolean {
  try {
    const stat = statSync(heartbeatPath);
    return nowMs - stat.mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  process.exit(isHeartbeatHealthy() ? 0 : 1);
}
