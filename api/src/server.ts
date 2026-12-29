import { app } from "./app.js";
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

async function startServer(): Promise<void> {
  void connectValkey();
  startProviderHealthSync();

  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT }, "DocLens API listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down API server");
    stopProviderHealthSync();
    server.close(async () => {
      const timedOut = await waitForActiveStreams(10_000);
      if (timedOut) {
        await markActiveLocalStreamsInterrupted();
        abortAllLocalStreams("Server shutting down");
        await waitForActiveStreams(2_000);
      }
      await closeStreamSignals();
      await closeQueues();
      await closeValkey();
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch(async (err) => {
  const errName = err instanceof Error ? err.name : "UnknownError";
  const errMessage = err instanceof Error ? err.message : "Failed to start server";
  logger.error({ errName, errMessage }, "Fatal startup error");
  stopProviderHealthSync();
  await closeStreamSignals();
  await closeQueues();
  await closeValkey();
  await prisma.$disconnect();
  process.exit(1);
});
