import type { ChatTurn } from "../lib/llm.js";
import { formatSourcesBlock } from "./prompts.js";
import type { RetrievedChunk } from "./retrieval.js";

export interface FittedContext {
  /** Sources that fit, best first. Marker ids are 1..n over exactly these. */
  chunks: RetrievedChunk[];
  history: ChatTurn[];
  sourcesBlock: string;
  totalTokens: number;
  trimmedSources: number;
  trimmedTurns: number;
}

const tokens = (text: string): number => Math.ceil(text.length / 4);

export function buildSourcesBlock(chunks: RetrievedChunk[]): string {
  return formatSourcesBlock(
    chunks.map((chunk, idx) => ({
      id: idx + 1,
      documentTitle: chunk.documentTitle,
      versionNumber: chunk.versionNumber,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      sectionPath: chunk.sectionPath,
      content: chunk.content,
    })),
  );
}

/**
 * Makes sources + question + history fit `maxTokens` instead of refusing: the lowest-ranked sources
 * go first (down to the best one), then the oldest history turns. Null only when the best source
 * and the question alone do not fit. Pure; marker ids are built from the trimmed list, so they stay
 * contiguous.
 */
export function fitContext(input: {
  chunks: RetrievedChunk[];
  history: ChatTurn[];
  question: string;
  maxTokens: number;
}): FittedContext | null {
  const questionTokens = tokens(input.question);
  let chunks = input.chunks;
  let history = input.history;
  const total = () =>
    tokens(buildSourcesBlock(chunks)) +
    questionTokens +
    history.reduce((sum, turn) => sum + tokens(turn.content), 0);

  while (chunks.length > 1 && total() > input.maxTokens) {
    chunks = chunks.slice(0, -1);
  }
  while (history.length > 0 && total() > input.maxTokens) {
    history = history.slice(1);
  }
  if (total() > input.maxTokens) {
    return null;
  }

  const trimmedTurns = input.history.length - history.length;
  if (trimmedTurns > 0) {
    // A reply with no question before it is not a usable history.
    while (history[0]?.role === "ASSISTANT") {
      history = history.slice(1);
    }
  }

  return {
    chunks,
    history,
    sourcesBlock: buildSourcesBlock(chunks),
    totalTokens: total(),
    trimmedSources: input.chunks.length - chunks.length,
    trimmedTurns: input.history.length - history.length,
  };
}
