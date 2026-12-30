import type { ChatTurn } from "../lib/llm.js";
import type { AnswerStreamSession } from "./answerStream.js";
import type { resolveConversationScope } from "./chatHelpers.js";

/** What every step of one answer needs. */
export interface AnswerContext {
  userId: string;
  conversationId: string;
  question: string;
  history: ChatTurn[];
  session: AnswerStreamSession;
  signal: AbortSignal;
  findAll: boolean;
  reaskMessageId?: string;
  scope: Awaited<ReturnType<typeof resolveConversationScope>>;
}
