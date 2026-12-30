import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { rewriteQuery } from "../lib/llm.js";
import type { AnswerContext } from "./answerContext.js";
import { AI_ERROR_MESSAGE } from "./chatHelpers.js";
import { understandingDetail } from "./chatSteps.js";
import { itemToSource } from "./findAll.js";
import { scanForItems, type FindAllScan } from "./findAll.service.js";
import {
  getSmallLibraryChunks,
  getSmallScopeChunks,
  retrieveChunks,
  type RetrievalResult,
  type RetrievedChunk,
} from "./retrieval.js";

export interface GatheredSources {
  answerStart: number;
  rewriteMs: number;
  scan: FindAllScan | null;
  wholeScope: RetrievedChunk[] | null;
  retrieval: RetrievalResult | null;
  retrievalLog: {
    retrievalMode: string;
    embedMs: number;
    sqlMs: number;
    rerankMs: number;
  };
  scopeMode: "findAll" | "whole" | "retrieved";
  chunks: RetrievedChunk[];
}

// Retrieval-ranked chunks first so the most relevant passages get the lowest marker numbers.
function rankedFirst(ranked: RetrievedChunk[], all: RetrievedChunk[]): RetrievedChunk[] {
  const seen = new Set(ranked.map((c) => c.chunkId));
  return [...ranked, ...all.filter((c) => !seen.has(c.chunkId))];
}

/** Rewrites a follow-up into a search query. Returns null if the answer was stopped. */
async function understandQuestion(
  ctx: AnswerContext,
): Promise<{ searchQuery: string; rewriteMs: number } | null> {
  const { history, question, session, signal } = ctx;
  const rewriteStart = Date.now();
  const searchQuery =
    history.length > 0 ? await rewriteQuery(history, question, signal) : question;
  const rewriteMs = history.length > 0 ? Date.now() - rewriteStart : 0;
  if (signal.aborted) {
    await session.markStopped();
    return null;
  }
  if (history.length > 0) {
    session.emit("status", {
      stage: "understanding",
      text: "Understanding your follow-up…",
      detail: understandingDetail(searchQuery),
    });
  }
  session.emit("status", { stage: "searching", text: "Searching your documents…" });
  return { searchQuery, rewriteMs };
}

/** Reads the small scope or retrieves the top chunks. Returns null if the answer was stopped. */
async function searchPassages(
  ctx: AnswerContext,
  searchQuery: string,
  scan: FindAllScan | null,
): Promise<Pick<GatheredSources, "wholeScope" | "retrieval"> | null> {
  const { userId, session, signal, scope } = ctx;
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
    return null;
  }
  const retrieval = scan
    ? null
    : await retrieveChunks(
        userId,
        searchQuery,
        scope.readyIds,
        undefined,
        // A scope that is read whole needs no better order.
        wholeScope ? undefined : { signal },
      );
  if (signal.aborted) {
    await session.markStopped();
    return null;
  }
  return { wholeScope, retrieval };
}

/** Finds the passages to answer from. Returns null if the answer was stopped. */
export async function gatherSources(ctx: AnswerContext): Promise<GatheredSources | null> {
  const { userId, session, signal, findAll, scope } = ctx;
  const answerStart = Date.now();
  const understood = await understandQuestion(ctx);
  if (!understood) return null;
  const { searchQuery, rewriteMs } = understood;

  // Find all (F3) reads every passage instead of the top few; its items become the sources below.
  const scan = findAll
    ? await scanForItems({
        userId,
        question: searchQuery,
        scopeDocumentIds: scope.readyIds,
        emit: session.emit,
        signal,
      })
    : null;
  if (findAll && !scan) {
    await session.markStopped();
    return null; // stopped by the user: nothing is saved, like a normal stop
  }
  if (scan?.allFailed) {
    // Every batch failed: "I couldn't find this" would be a false answer. Use the provider-down
    // path (ERROR message, AI_UNAVAILABLE or AI_QUOTA_EXCEEDED), with no receipt.
    throw scan.lastError ?? new AppError(503, "AI_UNAVAILABLE", AI_ERROR_MESSAGE);
  }

  const searched = await searchPassages(ctx, searchQuery, scan);
  if (!searched) return null;
  const { wholeScope, retrieval } = searched;
  const retrievalLog = {
    retrievalMode: retrieval?.retrievalMode ?? "findAll",
    embedMs: retrieval?.timing.embedMs ?? 0,
    sqlMs: retrieval?.timing.sqlMs ?? 0,
    rerankMs: retrieval?.timing.rerankMs ?? 0,
  };

  const scopeMode = scan ? "findAll" : wholeScope ? "whole" : "retrieved";
  const chunks = scan
    ? scan.items.map(itemToSource)
    : wholeScope
      ? rankedFirst(retrieval?.chunks ?? [], wholeScope)
      : (retrieval?.chunks ?? []);

  return {
    answerStart,
    rewriteMs,
    scan,
    wholeScope,
    retrieval,
    retrievalLog,
    scopeMode,
    chunks,
  };
}
