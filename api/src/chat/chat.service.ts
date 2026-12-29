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
import {
  createAnswerStreamSession,
  STREAM_SOURCE_DELETED_MESSAGE,
  trackStreamPromise,
  type AnswerStreamSession,
  type StreamEmitter,
} from "./answerStream.js";
import { getSmallLibraryChunks, getSmallScopeChunks, retrieveChunks, type RetrievedChunk } from "./retrieval.js";

// Retrieval-ranked chunks first so the most relevant passages get the lowest marker numbers.
function rankedFirst(ranked: RetrievedChunk[], all: RetrievedChunk[]): RetrievedChunk[] {
  const seen = new Set(ranked.map((c) => c.chunkId));
  return [...ranked, ...all.filter((c) => !seen.has(c.chunkId))];
}

export type SseEmitter = StreamEmitter;

function isForeignKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2003"
  );
}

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

export type PreparedAnswerStream =
  | { kind: "busy"; message: string }
  | { kind: "started"; session: AnswerStreamSession; run: (callerSignal?: AbortSignal) => Promise<void> };

export async function prepareAnswerStream(params: {
  userId: string;
  conversationId: string;
  question: string;
  reaskMessageId?: string;
  findAll?: boolean;
}): Promise<PreparedAnswerStream> {
  const { userId, conversationId, question, reaskMessageId, findAll = false } = params;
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

  // Acquire the Find all lock before creating AnswerStream or saving the question.
  const lease = findAll ? await tryAcquireFindAll(userId) : null;
  if (findAll && !lease) {
    return { kind: "busy", message: FIND_ALL_BUSY_MESSAGE };
  }

  // Load recent history before inserting the new user message so it does not include itself.
  const recentMessages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: "desc" },
    take: 4,
    select: { role: true, content: true },
  });
  const history: ChatTurn[] = recentMessages.reverse();

  let session: AnswerStreamSession;
  try {
    session = await createAnswerStreamSession({
      userId,
      conversationId,
      conversationTitle: conversation.title,
      question,
    });
  } catch (err) {
    if (lease) {
      await releaseFindAll(lease);
    }
    throw err;
  }

  const run = async (callerSignal?: AbortSignal): Promise<void> => {
    const combinedSignal = callerSignal
      ? AbortSignal.any([session.signal, callerSignal])
      : session.signal;
    try {
      await runAnswerPipeline({
        userId,
        conversationId,
        question,
        history,
        session,
        signal: combinedSignal,
        findAll,
        ...(reaskMessageId ? { reaskMessageId } : {}),
      });
    } finally {
      await session.close();
      if (lease) {
        await releaseFindAll(lease);
      }
    }
  };

  return { kind: "started", session, run };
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
  const prepared = await prepareAnswerStream({
    userId,
    conversationId,
    question,
    findAll,
    ...(reaskMessageId ? { reaskMessageId } : {}),
  });
  if (prepared.kind === "busy") {
    emit("error", { code: "FIND_ALL_BUSY", message: prepared.message });
    return;
  }
  prepared.session.attachWriter(emit);
  const runner = prepared.run(signal);
  trackStreamPromise(runner);
  await runner;
}

async function runAnswerPipeline(params: {
  userId: string;
  conversationId: string;
  question: string;
  history: ChatTurn[];
  session: AnswerStreamSession;
  signal: AbortSignal;
  findAll: boolean;
  reaskMessageId?: string;
}): Promise<void> {
  const { userId, conversationId, question, history, session, signal, findAll, reaskMessageId } =
    params;
  const emit = session.emit;

  if (signal.aborted) {
    await session.markStopped();
    return;
  }

  const currentConv = await getOwnedConversation(userId, conversationId);
  const scope = await resolveConversationScope(
    userId,
    currentConv.scopeDocumentIds,
    currentConv.folderId,
  );
  if (scope.emptyReply) {
    emit("token", { text: scope.emptyReply });
    await session.complete((tx) =>
      saveAssistantReply(
        {
          userId,
          conversationId,
          content: scope.emptyReply,
          status: "NOT_FOUND",
          notice: scope.notice,
          reaskedFromMessageId: reaskMessageId ?? null,
        },
        tx,
      ),
    );
    return;
  }

  try {
    const answerStart = Date.now();
    const rewriteStart = Date.now();
    const searchQuery =
      history.length > 0 ? await rewriteQuery(history, question, signal) : question;
    const rewriteMs = history.length > 0 ? Date.now() - rewriteStart : 0;
    if (signal.aborted) {
      await session.markStopped();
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
          signal,
        })
      : null;
    if (findAll && !scan) {
      await session.markStopped();
      return; // stopped by the user: nothing is saved, like a normal stop
    }
    if (scan?.allFailed) {
      // Every batch failed: "I couldn't find this" would be a false answer. Use the provider-down
      // path (ERROR message, AI_UNAVAILABLE or AI_QUOTA_EXCEEDED), with no receipt.
      throw scan.lastError ?? new AppError(503, "AI_UNAVAILABLE", AI_ERROR_MESSAGE);
    }

    const retrieval = scan ? null : await retrieveChunks(userId, searchQuery, scope.readyIds);
    if (signal.aborted) {
      await session.markStopped();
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
    if (signal.aborted) {
      await session.markStopped();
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

    if (signal.aborted) {
      await session.markStopped();
      return;
    }

    emit("status", { stage: "verifying", text: "Checking citations…" });
    const validated = validateCitations(rawAnswer, sources);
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
        firstTokenMs: firstTokenMs ?? Date.now() - answerStart,
        totalMs: Date.now() - answerStart,
      },
      "Chat answer completed",
    );
  } catch (err) {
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
}
