import { isDailyQuotaError } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import type { AnswerContext } from "./answerContext.js";
import { logFindAllDone } from "./answerLog.js";
import type { GatheredSources } from "./answerSources.js";
import { AI_ERROR_MESSAGE, saveAssistantReply } from "./chatHelpers.js";
import { NOT_FOUND_MESSAGE } from "./citations.js";
import { isListQuestion } from "./findAll.js";
import type { FindAllScan } from "./findAll.service.js";
import { STREAM_SOURCE_DELETED_MESSAGE } from "./streamConstants.js";

function isForeignKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2003"
  );
}

/** The scope holds nothing to search: say why, without calling any model. */
export async function replyEmptyScope(ctx: AnswerContext, content: string): Promise<void> {
  const { userId, conversationId, session, scope, reaskMessageId } = ctx;
  session.emit("token", { text: content });
  await session.complete((tx) =>
    saveAssistantReply(
      {
        userId,
        conversationId,
        content,
        status: "NOT_FOUND",
        notice: scope.notice,
        reaskedFromMessageId: reaskMessageId ?? null,
      },
      tx,
    ),
  );
}

// Nothing matched: the exact not-found reply with the receipt, no answer call (US5).
export async function replyNoItemsFound(
  ctx: AnswerContext,
  scan: FindAllScan,
  answerStart: number,
): Promise<void> {
  const { userId, conversationId, session, scope, reaskMessageId } = ctx;
  session.emit("token", { text: NOT_FOUND_MESSAGE });
  let savedMessageId = "";
  const completed = await session.complete(async (tx) => {
    const saved = await saveAssistantReply(
      {
        userId,
        conversationId,
        content: NOT_FOUND_MESSAGE,
        status: "NOT_FOUND",
        notice: scope.notice,
        coverage: scan.coverage,
        reaskedFromMessageId: reaskMessageId ?? null,
      },
      tx,
    );
    savedMessageId = saved.messageId;
    return saved;
  });
  if (completed) {
    logFindAllDone(conversationId, savedMessageId, "NOT_FOUND", scan, 0, answerStart);
  }
}

export function isBelowThreshold({ scan, wholeScope, retrieval }: GatheredSources): boolean {
  return (
    !scan &&
    !wholeScope &&
    retrieval !== null &&
    (retrieval.chunks.length === 0 ||
      (retrieval.bestSimilarity < retrieval.minRelevance && retrieval.keywordCount === 0))
  );
}

export async function replyBelowThreshold(
  ctx: AnswerContext,
  gathered: GatheredSources,
): Promise<void> {
  const { userId, conversationId, question, history, session, scope, reaskMessageId } = ctx;
  const { answerStart, rewriteMs, retrievalLog, scopeMode } = gathered;
  // An empty readyIds means "whole library", so count the ready documents instead.
  const documentsSearched =
    scope.readyIds.length > 0
      ? scope.readyIds.length
      : await prisma.document.count({ where: { userId, currentVersionId: { not: null } } });
  session.emit("status", {
    stage: "notFound",
    text: "No strong match found",
    detail: { documentsSearched },
  });
  session.emit("token", { text: NOT_FOUND_MESSAGE });
  let savedMessageId = "";
  const completed = await session.complete(async (tx) => {
    const saved = await saveAssistantReply(
      {
        userId,
        conversationId,
        content: NOT_FOUND_MESSAGE,
        status: "NOT_FOUND",
        notice: scope.notice,
        reaskedFromMessageId: reaskMessageId ?? null,
      },
      tx,
    );
    savedMessageId = saved.messageId;
    return { ...saved, listHint: isListQuestion(question) };
  });
  if (completed) {
    logger.info(
      {
        conversationId,
        messageId: savedMessageId,
        status: "NOT_FOUND",
        scopeMode,
        isFollowUp: history.length > 0,
        rewriteMs,
        ...retrievalLog,
        firstTokenMs: Date.now() - answerStart,
        totalMs: Date.now() - answerStart,
      },
      "Chat answer completed",
    );
  }
}

export async function handleAnswerFailure(ctx: AnswerContext, err: unknown): Promise<void> {
  const { userId, conversationId, session, signal, scope } = ctx;
  if (signal.aborted) {
    await session.markStopped();
    return;
  }
  if (isForeignKeyError(err)) {
    logger.warn({ conversationId, userId, streamId: session.streamId }, "Source deleted during answer");
    await session.fail("SOURCE_DELETED", STREAM_SOURCE_DELETED_MESSAGE);
    return;
  }
  const errName = err instanceof Error ? err.name : "UnknownError";
  logger.warn({ conversationId, userId, errName }, "Chat answer generation failed");
  await session.fail(
    isDailyQuotaError(err) ? "AI_QUOTA_EXCEEDED" : "AI_UNAVAILABLE",
    AI_ERROR_MESSAGE,
    (tx) =>
      saveAssistantReply(
        {
          userId,
          conversationId,
          content: AI_ERROR_MESSAGE,
          status: "ERROR",
          notice: scope.notice,
        },
        tx,
      ),
  );
}
