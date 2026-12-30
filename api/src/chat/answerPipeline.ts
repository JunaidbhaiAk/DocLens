import type { ChatTurn } from "../lib/llm.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import type { AnswerContext } from "./answerContext.js";
import { generateAndSaveAnswer } from "./answerGenerate.js";
import {
  handleAnswerFailure,
  isBelowThreshold,
  replyBelowThreshold,
  replyEmptyScope,
  replyNoItemsFound,
} from "./answerReplies.js";
import { gatherSources } from "./answerSources.js";
import { createAnswerStreamSession, type AnswerStreamSession } from "./answerStream.js";
import { resolveConversationScope } from "./chatHelpers.js";
import { getOwnedConversation } from "./chat.service.js";
import { releaseFindAll, tryAcquireFindAll } from "./findAll.service.js";
import type { StreamEmitter } from "./streamConstants.js";
import { trackStreamPromise } from "./streamRegistry.js";

export type SseEmitter = StreamEmitter;

const FIND_ALL_BUSY_MESSAGE = "A Find all search is already running.";

export type PreparedAnswerStream =
  | { kind: "busy"; message: string }
  | { kind: "started"; session: AnswerStreamSession; run: (callerSignal?: AbortSignal) => Promise<void> };

async function assertReaskTarget(
  userId: string,
  conversationId: string,
  reaskMessageId: string,
): Promise<void> {
  const targetMsg = await prisma.message.findFirst({
    where: { id: reaskMessageId, conversationId, userId, role: "ASSISTANT" },
    select: { id: true },
  });
  if (!targetMsg) {
    throw new AppError(404, "NOT_FOUND", "Target answer not found.");
  }
}

async function loadRecentHistory(userId: string, conversationId: string): Promise<ChatTurn[]> {
  const recentMessages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: "desc" },
    take: 4,
    select: { role: true, content: true },
  });
  return recentMessages.reverse();
}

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
    await assertReaskTarget(userId, conversationId, reaskMessageId);
  }

  // Acquire the Find all lock before creating AnswerStream or saving the question.
  const lease = findAll ? await tryAcquireFindAll(userId) : null;
  if (findAll && !lease) {
    return { kind: "busy", message: FIND_ALL_BUSY_MESSAGE };
  }

  // Load recent history before inserting the new user message so it does not include itself.
  const history = await loadRecentHistory(userId, conversationId);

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

async function runAnswerPipeline(params: Omit<AnswerContext, "scope">): Promise<void> {
  const { userId, conversationId, session, signal } = params;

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
  const ctx: AnswerContext = { ...params, scope };
  if (scope.emptyReply) {
    await replyEmptyScope(ctx, scope.emptyReply);
    return;
  }

  try {
    const gathered = await gatherSources(ctx);
    if (!gathered) return;
    if (gathered.scan && gathered.scan.items.length === 0) {
      await replyNoItemsFound(ctx, gathered.scan, gathered.answerStart);
      return;
    }
    if (isBelowThreshold(gathered)) {
      await replyBelowThreshold(ctx, gathered);
      return;
    }
    await generateAndSaveAnswer(ctx, gathered);
  } catch (err) {
    await handleAnswerFailure(ctx, err);
  }
}
