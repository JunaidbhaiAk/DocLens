import type { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { rewriteQuery, streamAnswer, type ChatTurn } from "../lib/llm.js";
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
import { NOT_FOUND_MESSAGE, validateCitations, type CitationSourceInput } from "./citations.js";
import { formatSourcesBlock } from "./prompts.js";
import { retrieveChunks } from "./retrieval.js";

export type SseEmitter = (event: "token" | "final" | "error", data: unknown) => void;

export async function getOwnedConversation(userId: string, conversationId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: {
      id: true,
      title: true,
      scopeDocumentIds: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  if (!conv) {
    throw new AppError(404, "NOT_FOUND", "Conversation not found.");
  }
  return conv;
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
  return prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      scopeDocumentIds: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function createConversation(userId: string, scopeDocumentIds: string[]) {
  const validScope = await validateOwnedScopeIds(userId, scopeDocumentIds);
  return prisma.conversation.create({
    data: {
      userId,
      scopeDocumentIds: validScope,
    },
    select: {
      id: true,
      title: true,
      scopeDocumentIds: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function updateConversation(
  userId: string,
  conversationId: string,
  input: { title?: string; scopeDocumentIds?: string[] },
) {
  await getOwnedConversation(userId, conversationId);
  const data: Prisma.ConversationUpdateInput = {};
  if (input.title !== undefined) {
    data.title = input.title;
  }
  if (input.scopeDocumentIds !== undefined) {
    data.scopeDocumentIds = await validateOwnedScopeIds(userId, input.scopeDocumentIds);
  }

  return prisma.conversation.update({
    where: { id: conversationId },
    data,
    select: {
      id: true,
      title: true,
      scopeDocumentIds: true,
      createdAt: true,
      updatedAt: true,
    },
  });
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
      createdAt: true,
      citations: {
        orderBy: { marker: "asc" },
        select: citationSelect,
      },
    },
  });

  return messages.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    notice: m.notice,
    createdAt: m.createdAt,
    citations: m.citations.map(toCitationDto),
  }));
}

export async function answerQuestionStream(
  userId: string,
  conversationId: string,
  question: string,
  emit: SseEmitter,
): Promise<void> {
  const conversation = await getOwnedConversation(userId, conversationId);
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

  const scope = await resolveConversationScope(userId, conversation.scopeDocumentIds);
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
      }),
    );
    return;
  }

  try {
    const searchQuery = history.length > 0 ? await rewriteQuery(history, question) : question;
    const retrieval = await retrieveChunks(userId, searchQuery, scope.readyIds);

    const belowThreshold =
      retrieval.chunks.length === 0 ||
      (retrieval.bestSimilarity < env.MIN_RELEVANCE && retrieval.keywordCount === 0);

    if (belowThreshold) {
      emit("token", { text: NOT_FOUND_MESSAGE });
      emit(
        "final",
        await saveAssistantReply({
          userId,
          conversationId,
          content: NOT_FOUND_MESSAGE,
          status: "NOT_FOUND",
          notice: scope.notice,
        }),
      );
      return;
    }

    const sources: CitationSourceInput[] = retrieval.chunks.map((chunk, idx) => ({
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

    const sourcesBlock = formatSourcesBlock(
      sources.map((s) => ({
        id: s.markerId,
        documentTitle: s.documentTitle,
        versionNumber: s.versionNumber,
        pageStart: s.pageStart,
        pageEnd: s.pageEnd,
        sectionPath: s.sectionPath,
        content: s.content,
      })),
    );

    const historyTokens = history.reduce(
      (sum, turn) => sum + Math.ceil(turn.content.length / 4),
      0,
    );
    const totalContextTokens =
      Math.ceil(sourcesBlock.length / 4) + Math.ceil(question.length / 4) + historyTokens;

    if (totalContextTokens > env.MAX_CONTEXT_TOKENS) {
      const limitMsg = `Selected context (${totalContextTokens} tokens) exceeds the ${env.MAX_CONTEXT_TOKENS}-token limit. Narrow your document scope or shorten your question.`;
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

    const rawAnswer = await streamAnswer({
      sourcesBlock,
      history,
      question,
      onToken: (text) => emit("token", { text }),
    });

    const validated = validateCitations(rawAnswer, sources);
    emit(
      "final",
      await saveAssistantReply({
        userId,
        conversationId,
        content: validated.content,
        status: validated.status,
        notice: scope.notice,
        citations: validated.markers,
      }),
    );
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ conversationId, userId, errName }, "Chat answer generation failed");
    await saveAssistantReply({
      userId,
      conversationId,
      content: AI_ERROR_MESSAGE,
      status: "ERROR",
      notice: scope.notice,
    }).catch(() => undefined);
    emit("error", { code: "AI_UNAVAILABLE", message: AI_ERROR_MESSAGE });
  }
}
