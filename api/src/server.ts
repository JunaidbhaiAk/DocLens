import { app } from "./app.js";
import { drainServer } from "./chat/drainServer.js";
import { closeStreamSignals } from "./chat/streamSignals.js";
import { env } from "./env.js";
import { closeQueues } from "./jobs/queue.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { startProviderHealthSync, stopProviderHealthSync } from "./lib/providerHealth.js";
import { closeValkey, connectValkey } from "./lib/valkey.js";

// Below the 10 s Compose gives this container to stop.
const API_SHUTDOWN_GRACE_MS = 7_000;

async function startServer(): Promise<void> {
  void connectValkey();
  startProviderHealthSync();

  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT }, "DocLens API listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "Shutting down API server");
    stopProviderHealthSync();
    void drainServer(server, API_SHUTDOWN_GRACE_MS).then(async () => {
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
