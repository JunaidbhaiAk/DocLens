import { env } from "../env.js";
import { streamAnswer } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import type { AnswerContext } from "./answerContext.js";
import { logFindAllDone } from "./answerLog.js";
import type { GatheredSources } from "./answerSources.js";
import { saveAssistantReply } from "./chatHelpers.js";
import { foundDetail } from "./chatSteps.js";
import { validateCitations, type CitationSourceInput } from "./citations.js";
import { fitContext, type FittedContext } from "./contextFit.js";
import { isListQuestion } from "./findAll.js";

interface AnswerTiming {
  firstTokenMs: number | null;
}

/** Fits sources and history into the token limit, or fails the stream and returns null. */
async function fitSources(
  ctx: AnswerContext,
  gathered: GatheredSources,
): Promise<FittedContext | null> {
  const { userId, conversationId, question, history, session, scope } = ctx;
  // Too much context is trimmed, not refused: weakest sources first, then oldest turns (F12).
  const fitted = fitContext({
    chunks: gathered.chunks,
    history,
    question,
    maxTokens: env.MAX_CONTEXT_TOKENS,
  });
  if (!fitted) {
    const limitMsg = `This question is too long to answer with the ${env.MAX_CONTEXT_TOKENS}-token limit. Shorten your question or narrow your document scope.`;
    await session.fail("CONTEXT_TOO_LARGE", limitMsg, (tx) =>
      saveAssistantReply(
        {
          userId,
          conversationId,
          content: limitMsg,
          status: "ERROR",
          notice: scope.notice,
        },
        tx,
      ),
    );
    return null;
  }
  return fitted;
}

function toCitationSources(fitted: FittedContext): CitationSourceInput[] {
  return fitted.chunks.map((chunk, idx) => ({
    markerId: idx + 1,
    documentId: chunk.documentId,
    versionId: chunk.versionId,
    chunkId: chunk.chunkId,
    documentTitle: chunk.documentTitle,
    versionNumber: chunk.versionNumber,
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    sectionPath: chunk.sectionPath,
    content: chunk.content,
  }));
}

async function saveValidatedAnswer(
  ctx: AnswerContext,
  gathered: GatheredSources,
  fitted: FittedContext,
  validated: ReturnType<typeof validateCitations>,
  timing: AnswerTiming,
): Promise<void> {
  const { userId, conversationId, question, history, session, scope, reaskMessageId } = ctx;
  const { answerStart, rewriteMs, scan, retrievalLog, scopeMode } = gathered;
  const { trimmedSources, trimmedTurns } = fitted;
  let savedMessageId = "";
  let savedStatus: string = validated.status;
  const completed = await session.complete(async (tx) => {
    const saved = await saveAssistantReply(
      {
        userId,
        conversationId,
        content: validated.content,
        status: validated.status,
        notice: scope.notice,
        verification: validated.verification,
        // If the answer had to drop items to fit, the receipt says how many it shows.
        coverage: scan ? { ...scan.coverage, itemsShown: fitted.chunks.length } : null,
        reaskedFromMessageId: reaskMessageId ?? null,
        citations: validated.markers,
      },
      tx,
    );
    savedMessageId = saved.messageId;
    savedStatus = saved.status;
    return { ...saved, listHint: !scan && isListQuestion(question) };
  });
  if (!completed) {
    return;
  }
  if (scan) {
    logFindAllDone(conversationId, savedMessageId, savedStatus, scan, fitted.chunks.length, answerStart);
    return;
  }
  logger.info(
    {
      conversationId,
      messageId: savedMessageId,
      status: savedStatus,
      isFollowUp: history.length > 0,
      chunkCount: fitted.chunks.length,
      trimmedSources,
      trimmedTurns,
      scopeMode,
      rewriteMs,
      ...retrievalLog,
      firstTokenMs: timing.firstTokenMs ?? Date.now() - answerStart,
      totalMs: Date.now() - answerStart,
    },
    "Chat answer completed",
  );
}

export async function generateAndSaveAnswer(
  ctx: AnswerContext,
  gathered: GatheredSources,
): Promise<void> {
  const { question, session, signal } = ctx;
  const { answerStart, scan } = gathered;
  const fitted = await fitSources(ctx, gathered);
  if (!fitted) return;

  if (!scan) {
    session.emit("status", {
      stage: "found",
      text: "Found relevant passages",
      detail: foundDetail(fitted.chunks),
    });
  }

  const sources = toCitationSources(fitted);

  session.emit("status", { stage: "writing", text: "Writing…" });
  const timing: AnswerTiming = { firstTokenMs: null };
  const rawAnswer = await streamAnswer({
    sourcesBlock: fitted.sourcesBlock,
    history: fitted.history,
    question,
    onToken: (text) => {
      if (timing.firstTokenMs === null) {
        timing.firstTokenMs = Date.now() - answerStart;
      }
      session.emit("token", { text });
    },
    signal,
  });

  if (signal.aborted) {
    await session.markStopped();
    return;
  }

  session.emit("status", { stage: "verifying", text: "Checking citations…" });
  const validated = validateCitations(rawAnswer, sources);
  await saveValidatedAnswer(ctx, gathered, fitted, validated, timing);
}
