import { chatApp } from "./chatApp.js";
import {
  abortAllLocalStreams,
  markActiveLocalStreamsInterrupted,
  waitForActiveStreams,
} from "./chat/answerStream.js";
import { closeStreamSignals } from "./chat/streamSignals.js";
import { env } from "./env.js";
import { closeQueues } from "./jobs/queue.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { startProviderHealthSync, stopProviderHealthSync } from "./lib/providerHealth.js";
import { closeValkey, connectValkey } from "./lib/valkey.js";

// Leaves headroom inside Compose stop_grace_period (65 s) to close DB/Valkey cleanly.
const CHAT_SHUTDOWN_GRACE_MS = 55_000;

async function startChatServer(): Promise<void> {
  void connectValkey();
  startProviderHealthSync();

  const server = chatApp.listen(env.CHAT_PORT, () => {
    logger.info({ port: env.CHAT_PORT }, "DocLens chat service listening");
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      logger.warn({ signal }, "Second shutdown signal received; exiting immediately");
      process.exit(1);
    }
    shuttingDown = true;
    logger.info({ signal }, "Shutting down chat service");
    stopProviderHealthSync();

    // Stop accepting new HTTP connections, but keep Postgres/Valkey open so in-flight streams finish.
    const finishShutdown = async () => {
      const timedOut = await waitForActiveStreams(CHAT_SHUTDOWN_GRACE_MS);
      if (timedOut) {
        logger.warn({ graceMs: CHAT_SHUTDOWN_GRACE_MS }, "Chat shutdown grace expired; interrupting active streams");
        await markActiveLocalStreamsInterrupted();
        abortAllLocalStreams("Chat service shutting down");
        await waitForActiveStreams(2_000);
      }
      await closeStreamSignals();
      await closeQueues();
      await closeValkey();
      await prisma.$disconnect();
      process.exit(timedOut ? 1 : 0);
    };

    server.close(() => {
      void finishShutdown();
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startChatServer().catch(async (err: unknown) => {
  const errName = err instanceof Error ? err.name : "UnknownError";
  const errMessage = err instanceof Error ? err.message : "Failed to start chat service";
  logger.error({ errName, errMessage }, "Fatal chat service startup error");
  stopProviderHealthSync();
  await closeStreamSignals();
  await closeQueues();
  await closeValkey();
  await prisma.$disconnect();
  process.exit(1);
});
