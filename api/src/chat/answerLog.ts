import { logger } from "../lib/logger.js";
import type { FindAllScan } from "./findAll.service.js";

export function logFindAllDone(
  conversationId: string,
  messageId: string,
  status: string,
  scan: FindAllScan,
  itemsShown: number,
  answerStart: number,
): void {
  // Counts and timings only: never the question, a quote or document text.
  logger.info(
    {
      conversationId,
      messageId,
      status,
      scopeMode: "findAll",
      chunksRead: scan.coverage.read,
      chunksTotal: scan.coverage.total,
      chunksFailed: scan.coverage.failed,
      batches: scan.batches,
      retriedBatches: scan.retriedBatches,
      failedBatches: scan.failedBatches,
      itemsFound: scan.coverage.itemsFound,
      itemsShown,
      scanMs: scan.scanMs,
      totalMs: Date.now() - answerStart,
    },
    "Find all completed",
  );
}
