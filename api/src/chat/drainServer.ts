import type { Server } from "node:http";
import {
  abortAllLocalStreams,
  markActiveLocalStreamsInterrupted,
  waitForActiveStreams,
} from "./streamRegistry.js";

const INTERRUPT_WAIT_MS = 2_000;

function within(work: Promise<unknown>, limitMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), limitMs);
    void work.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * Stops accepting connections and lets open requests and running answers finish. The time limit
 * covers both, because an open answer keeps its connection open. After it, running answers are
 * marked INTERRUPTED and all connections are closed. Returns true when the time ran out.
 */
export async function drainServer(server: Server, graceMs: number): Promise<boolean> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  // A browser's kept-alive connection turns idle after its answer and would hold the server open.
  const idleTimer = setInterval(() => server.closeIdleConnections(), 250);
  try {
    // An answer whose reader has gone runs on without a connection, so it is awaited separately.
    const finished = closed.then(() => waitForActiveStreams(graceMs));
    if (await within(finished, graceMs)) {
      return false;
    }
    await markActiveLocalStreamsInterrupted();
    abortAllLocalStreams("Server shutting down");
    await waitForActiveStreams(INTERRUPT_WAIT_MS);
    return true;
  } finally {
    clearInterval(idleTimer);
    server.closeAllConnections();
  }
}
