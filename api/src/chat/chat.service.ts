import type { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { verifyOwnedFolder } from "../folders/folders.helpers.js";
import { AppError } from "../lib/errors.js";
import { isDailyQuotaError, rewriteQuery, streamAnswer, type ChatTurn } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  AI_ERROR_MESSAGE,
  citationSelect,
  resolveConversationScope,
  saveAssistantReply,
  toCitationDto,
  type MessageDto,
} from "./chatHelpers.js";
import type { VerificationSummary } from "./numberCheck.js";
import { NOT_FOUND_MESSAGE, validateCitations, type CitationSourceInput } from "./citations.js";
import { buildOutdatedInfoByMessageId, getOutdatedConversationIds } from "./outdatedAnswers.js";
import { fitContext } from "./contextFit.js";
import { foundDetail, understandingDetail } from "./chatSteps.js";
import { isListQuestion, itemToSource, toCoverageDto } from "./findAll.js";
import {
  releaseFindAll,
  scanForItems,
  tryAcquireFindAll,
  type FindAllScan,
} from "./findAll.service.js";
import { getSmallLibraryChunks, getSmallScopeChunks, retrieveChunks, type RetrievedChunk } from "./retrieval.js";

// Retrieval-ranked chunks first so the most relevant passages get the lowest marker numbers.
function rankedFirst(ranked: RetrievedChunk[], all: RetrievedChunk[]): RetrievedChunk[] {
  const seen = new Set(ranked.map((c) => c.chunkId));
  return [...ranked, ...all.filter((c) => !seen.has(c.chunkId))];
}

export type SseEmitter = (event: "token" | "status" | "final" | "error", data: unknown) => void;

const conversationSelect = {
  id: true,
  title: true,
  folderId: true,
  folder: { select: { name: true } },
  scopeDocumentIds: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ConversationSelect;

type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

function toConversationDto(row: ConversationRow, hasOutdatedAnswers = false) {
  return {
    id: row.id,
    title: row.title,
    folderId: row.folderId,
    folderName: row.folder?.name ?? null,
    scopeDocumentIds: row.scopeDocumentIds,
    hasOutdatedAnswers,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getOwnedConversation(userId: string, conversationId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: conversationSelect,
  });

  if (!conv) {
    throw new AppError(404, "NOT_FOUND", "Conversation not found.");
  }
  return toConversationDto(conv);
}

async function validateOwnedScopeIds(userId: string, scopeIds: string[]): Promise<string[]> {
  const unique = Array.from(new Set(scopeIds));
  if (unique.length === 0) {
    return [];
  }

  const count = await prisma.document.count({
    where: { userId, id: { in: unique } },
  });
  if (count !== unique.length) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }
  return unique;
}

export async function listConversations(userId: string) {
  const rows = await prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: conversationSelect,
  });
  const outdatedIds = await getOutdatedConversationIds(
    userId,
    rows.map((r) => r.id),
  );
  return rows.map((row) => toConversationDto(row, outdatedIds.has(row.id)));
}

export async function createConversation(
  userId: string,
  scopeDocumentIds: string[],
  folderId?: string | null,
) {
  const validScope = await validateOwnedScopeIds(userId, scopeDocumentIds);
  if (folderId) {
    await verifyOwnedFolder(userId, folderId);
  }
  const created = await prisma.conversation.create({
    data: {
      userId,
      folderId: folderId ?? null,
      scopeDocumentIds: validScope,
    },
    select: conversationSelect,
  });
  return toConversationDto(created);
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  input: { title?: string; scopeDocumentIds?: string[]; folderId?: string | null },
) {
  await getOwnedConversation(userId, conversationId);
  const data: Prisma.ConversationUncheckedUpdateInput = {};
  if (input.title !== undefined) {
    data.title = input.title;
  }
  if (input.scopeDocumentIds !== undefined) {
    data.scopeDocumentIds = await validateOwnedScopeIds(userId, input.scopeDocumentIds);
  }
  if (input.folderId !== undefined) {
    if (input.folderId) {
      await verifyOwnedFolder(userId, input.folderId);
    }
    data.folderId = input.folderId;
  }

  const updated = await prisma.conversation.update({
    where: { id: conversationId },
    data,
    select: conversationSelect,
  });
  return toConversationDto(updated);
}

export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await getOwnedConversation(userId, conversationId);
  await prisma.conversation.delete({ where: { id: conversationId } });
}

export async function listMessages(
  userId: string,
  conversationId: string,
): Promise<MessageDto[]> {
  await getOwnedConversation(userId, conversationId);
  const messages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      role: true,
      content: true,
      status: true,
      notice: true,
      verification: true,
      coverage: true,
      reaskedFromMessageId: true,
      reaskedReplies: {
        select: {
          id: true,
          status: true,
          citations: { select: { versionNumber: true } },
        },
      },
      createdAt: true,
      citations: {
        orderBy: { marker: "asc" },
        select: citationSelect,
      },
    },
  });

  const outdatedMap = await buildOutdatedInfoByMessageId(userId, messages);

  let previousQuestion = "";
  return messages.map((m) => {
    const coverage = toCoverageDto(m.coverage);
    // Recomputed from the question that precedes the reply, so the hint survives a reload.
    const listHint =
      m.role === "ASSISTANT" &&
      coverage === null &&
      (m.status === "COMPLETE" || m.status === "NOT_FOUND") &&
      isListQuestion(previousQuestion);
    if (m.role === "USER") {
      previousQuestion = m.content;
    }
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      status: m.status,
      notice: m.notice,
      verification: (m.verification as VerificationSummary | null) ?? null,
      coverage,
      listHint,
      reaskedFromMessageId: m.reaskedFromMessageId,
      outdatedInfo: outdatedMap.get(m.id) ?? null,
      createdAt: m.createdAt,
      citations: m.citations.map(toCitationDto),
    };
  });
}

const FIND_ALL_BUSY_MESSAGE = "A Find all search is already running.";

function logFindAllDone(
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

export async function answerQuestionStream(
  userId: string,
  conversationId: string,
  question: string,
  emit: SseEmitter,
  signal?: AbortSignal,
  reaskMessageId?: string,
  findAll = false,
): Promise<void> {
  if (!findAll) {
    return answerQuestion(userId, conversationId, question, emit, false, signal, reaskMessageId);
  }
  // One Find all per user at a time: it is the expensive path (many model calls).
  const lease = await tryAcquireFindAll(userId);
  if (!lease) {
    emit("error", { code: "FIND_ALL_BUSY", message: FIND_ALL_BUSY_MESSAGE });
    return;
  }
  try {
    await answerQuestion(userId, conversationId, question, emit, true, signal, reaskMessageId);
  } finally {
    await releaseFindAll(lease);
  }
}

async function answerQuestion(
  userId: string,
  conversationId: string,
  question: string,
  emit: SseEmitter,
  findAll: boolean,
  signal?: AbortSignal,
  reaskMessageId?: string,
): Promise<void> {
  const conversation = await getOwnedConversation(userId, conversationId);
  if (reaskMessageId) {
    const targetMsg = await prisma.message.findFirst({
      where: { id: reaskMessageId, conversationId, userId, role: "ASSISTANT" },
      select: { id: true },
    });
    if (!targetMsg) {
      throw new AppError(404, "NOT_FOUND", "Target answer not found.");
    }
  }
  const recentMessages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: "desc" },
    take: 4,
    select: { role: true, content: true },
  });
  const history: ChatTurn[] = recentMessages.reverse();

  await prisma.$transaction([
    prisma.message.create({
      data: { conversationId, userId, role: "USER", content: question, status: "COMPLETE" },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { title: conversation.title ?? question.slice(0, 60), updatedAt: new Date() },
    }),
  ]);

  if (signal?.aborted) {
    return;
  }

  const scope = await resolveConversationScope(
    userId,
    conversation.scopeDocumentIds,
    conversation.folderId,
  );
  if (scope.emptyReply) {
    emit("token", { text: scope.emptyReply });
    emit(
      "final",
      await saveAssistantReply({
        userId,
        conversationId,
        content: scope.emptyReply,
        status: "NOT_FOUND",
        notice: scope.notice,
        reaskedFromMessageId: reaskMessageId ?? null,
      }),
    );
    return;
  }

  try {
    const answerStart = Date.now();
    const rewriteStart = Date.now();
    const searchQuery =
      history.length > 0 ? await rewriteQuery(history, question, signal) : question;
    const rewriteMs = history.length > 0 ? Date.now() - rewriteStart : 0;
    if (signal?.aborted) {
      return;
    }
    if (history.length > 0) {
      emit("status", {
        stage: "understanding",
        text: "Understanding your follow-up…",
        detail: understandingDetail(searchQuery),
      });
    }
    emit("status", { stage: "searching", text: "Searching your documents…" });

    // Find all (F3) reads every passage instead of the top few; its items become the sources below.
    const scan = findAll
      ? await scanForItems({
          userId,
          question: searchQuery,
          scopeDocumentIds: scope.readyIds,
          emit,
          ...(signal ? { signal } : {}),
        })
      : null;
    if (findAll && !scan) {
      return; // stopped by the user: nothing is saved, like a normal stop
    }
    if (scan?.allFailed) {
      // Every batch failed: "I couldn't find this" would be a false answer. Use the provider-down
      // path (ERROR message, AI_UNAVAILABLE or AI_QUOTA_EXCEEDED), with no receipt.
      throw scan.lastError ?? new AppError(503, "AI_UNAVAILABLE", AI_ERROR_MESSAGE);
    }

    const retrieval = scan ? null : await retrieveChunks(userId, searchQuery, scope.readyIds);
    if (signal?.aborted) {
      return;
    }
    const retrievalLog = {
      retrievalMode: retrieval?.retrievalMode ?? "findAll",
      embedMs: retrieval?.timing.embedMs ?? 0,
      sqlMs: retrieval?.timing.sqlMs ?? 0,
    };

    // A small scope is read whole: the model reads the documents and the answer prompt plus
    // validateCitations decide, instead of a similarity score that is low for questions ABOUT a
    // document ("who sent this?"). Explicit scope (TECH-04) and a whole library that is itself
    // small (TECH-06 F4) qualify; anything bigger keeps the threshold gate.
    const wholeScope = scan
      ? null
      : scope.readyIds.length > 0
        ? await getSmallScopeChunks(userId, scope.readyIds, env.SMALL_SCOPE_MAX_TOKENS)
        : await getSmallLibraryChunks(userId, env.SMALL_SCOPE_MAX_TOKENS);
    if (signal?.aborted) {
      return;
    }
    const scopeMode = scan ? "findAll" : wholeScope ? "whole" : "retrieved";
    const chunks = scan
      ? scan.items.map(itemToSource)
      : wholeScope
        ? rankedFirst(retrieval?.chunks ?? [], wholeScope)
        : (retrieval?.chunks ?? []);

    if (scan && scan.items.length === 0) {
      // Nothing matched: the exact not-found reply with the receipt, no answer call (US5).
      emit("token", { text: NOT_FOUND_MESSAGE });
      const savedNone = await saveAssistantReply({
        userId,
        conversationId,
        content: NOT_FOUND_MESSAGE,
        status: "NOT_FOUND",
        notice: scope.notice,
        coverage: scan.coverage,
        reaskedFromMessageId: reaskMessageId ?? null,
      });
      emit("final", savedNone);
      logFindAllDone(conversationId, savedNone.messageId, "NOT_FOUND", scan, 0, answerStart);
      return;
    }

    const belowThreshold =
      !scan &&
      !wholeScope &&
      retrieval !== null &&
      (retrieval.chunks.length === 0 ||
        (retrieval.bestSimilarity < retrieval.minRelevance && retrieval.keywordCount === 0));

    if (belowThreshold) {
      // An empty readyIds means "whole library", so count the ready documents instead.
      const documentsSearched =
        scope.readyIds.length > 0
          ? scope.readyIds.length
          : await prisma.document.count({ where: { userId, currentVersionId: { not: null } } });
      emit("status", {
        stage: "notFound",
        text: "No strong match found",
        detail: { documentsSearched },
      });
      emit("token", { text: NOT_FOUND_MESSAGE });
      const savedNotFound = await saveAssistantReply({
        userId,
        conversationId,
        content: NOT_FOUND_MESSAGE,
        status: "NOT_FOUND",
        notice: scope.notice,
        reaskedFromMessageId: reaskMessageId ?? null,
      });
      emit("final", { ...savedNotFound, listHint: isListQuestion(question) });
      logger.info(
        {
          conversationId,
          messageId: savedNotFound.messageId,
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
      return;
    }

    // Too much context is trimmed, not refused: weakest sources first, then oldest turns (F12).
    const fitted = fitContext({
      chunks,
      history,
      question,
      maxTokens: env.MAX_CONTEXT_TOKENS,
    });
    if (!fitted) {
      const limitMsg = `This question is too long to answer with the ${env.MAX_CONTEXT_TOKENS}-token limit. Shorten your question or narrow your document scope.`;
      await saveAssistantReply({
        userId,
        conversationId,
        content: limitMsg,
        status: "ERROR",
        notice: scope.notice,
      });
      emit("error", { code: "CONTEXT_TOO_LARGE", message: limitMsg });
      return;
    }
    const { trimmedSources, trimmedTurns } = fitted;

    if (!scan) {
      emit("status", {
        stage: "found",
        text: "Found relevant passages",
        detail: foundDetail(fitted.chunks),
      });
    }

    const sources: CitationSourceInput[] = fitted.chunks.map((chunk, idx) => ({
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

    emit("status", { stage: "writing", text: "Writing…" });
    let firstTokenMs: number | null = null;
    const rawAnswer = await streamAnswer({
      sourcesBlock: fitted.sourcesBlock,
      history: fitted.history,
      question,
      onToken: (text) => {
        if (firstTokenMs === null) {
          firstTokenMs = Date.now() - answerStart;
        }
        emit("token", { text });
      },
      signal,
    });

    if (signal?.aborted) {
      return;
    }

    emit("status", { stage: "verifying", text: "Checking citations…" });
    const validated = validateCitations(rawAnswer, sources);
    const saved = await saveAssistantReply({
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
    });
    emit("final", { ...saved, listHint: !scan && isListQuestion(question) });
    if (scan) {
      logFindAllDone(conversationId, saved.messageId, saved.status, scan, fitted.chunks.length, answerStart);
      return;
    }
    logger.info(
      {
        conversationId,
        messageId: saved.messageId,
        status: saved.status,
        isFollowUp: history.length > 0,
        chunkCount: fitted.chunks.length,
        trimmedSources,
        trimmedTurns,
        scopeMode,
        rewriteMs,
        ...retrievalLog,
        firstTokenMs: firstTokenMs ?? Date.now() - answerStart,
        totalMs: Date.now() - answerStart,
      },
      "Chat answer completed",
    );
  } catch (err) {
    if (signal?.aborted) {
      return;
    }
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ conversationId, userId, errName }, "Chat answer generation failed");
    await saveAssistantReply({
      userId,
      conversationId,
      content: AI_ERROR_MESSAGE,
      status: "ERROR",
      notice: scope.notice,
    }).catch(() => undefined);
    emit("error", {
      code: isDailyQuotaError(err) ? "AI_QUOTA_EXCEEDED" : "AI_UNAVAILABLE",
      message: AI_ERROR_MESSAGE,
    });
  }
}
