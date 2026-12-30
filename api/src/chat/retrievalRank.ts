import type { RetrievedChunk } from "./retrieval.js";

const RRF_K = 60;
// Rank 1 and rank 30 of one search are about 0.005 apart, so this reorders candidates that are close
// to each other but cannot lift a weak one over a chunk that both searches put on top. There is no
// such bonus for headings: they are part of the searched text, and counting them twice hurt.
const PHRASE_BOOST = 0.0025;
const MIN_PHRASE_CHARS = 3;
const MAX_SHORT_QUERY_WORDS = 5;
const EXCERPT_LEAD_CHARS = 50;

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function squash(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ");
}

function trimPunctuation(text: string): string {
  return text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
}

/** Quoted parts of the question, or a whole question so short that it is itself a phrase. */
function literalPhrases(query: string): string[] {
  const quoted = [...query.matchAll(/["\u201C\u201D]([^"\u201C\u201D]+)["\u201C\u201D]/g)].map((m) =>
    squash(m[1] ?? ""),
  );
  const count = words(query).length;
  const candidates =
    quoted.length > 0 ? quoted : count <= MAX_SHORT_QUERY_WORDS ? [squash(query)] : [];
  return candidates.map(trimPunctuation).filter((p) => p.length >= MIN_PHRASE_CHARS && words(p).length > 1);
}

/** Reciprocal Rank Fusion of the two searches, plus a small bonus for a verbatim phrase. */
export function mergeRanked(
  query: string,
  legs: ReadonlyArray<ReadonlyArray<RetrievedChunk>>,
): RetrievedChunk[] {
  const phrases = literalPhrases(query);
  const hasPhrase = (content: string) => {
    const text = phrases.length > 0 ? squash(content) : "";
    return phrases.some((p) => text.includes(p));
  };
  const scores = new Map<string, { chunk: RetrievedChunk; score: number }>();
  for (const leg of legs) {
    leg.forEach((chunk, index) => {
      const entry = scores.get(chunk.chunkId) ?? {
        chunk,
        score: hasPhrase(chunk.content) ? PHRASE_BOOST : 0,
      };
      entry.score += 1 / (RRF_K + index + 1);
      scores.set(chunk.chunkId, entry);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map((entry) => entry.chunk);
}

/**
 * The first `topK` chunks with at most `perDocument` from one document. Slots that would stay empty
 * go to the skipped chunks, best first, so a search in one document gets the full number (F13).
 */
export function selectChunks(
  ranked: RetrievedChunk[],
  limits: { topK: number; perDocument: number },
): RetrievedChunk[] {
  const perDocument = new Map<string, number>();
  const selected: RetrievedChunk[] = [];
  const skipped: RetrievedChunk[] = [];
  for (const chunk of ranked) {
    if (selected.length === limits.topK) {
      break;
    }
    const count = perDocument.get(chunk.documentId) ?? 0;
    if (count >= limits.perDocument) {
      skipped.push(chunk);
      continue;
    }
    perDocument.set(chunk.documentId, count + 1);
    selected.push(chunk);
  }
  return [...selected, ...skipped.slice(0, limits.topK - selected.length)];
}

/**
 * Applies the reranker's order (positions in `candidates`, best first). Positions it left out keep
 * their old order at the end. Null when the order is unusable: a position that is out of range or
 * repeated means the model did not do the task.
 */
export function applyRerankOrder<T>(candidates: T[], order: number[]): T[] | null {
  const chosen = new Set(order);
  const valid = order.every((i) => Number.isInteger(i) && i >= 0 && i < candidates.length);
  if (order.length === 0 || !valid || chosen.size !== order.length) {
    return null;
  }
  return [
    ...order.map((i) => candidates[i] as T),
    ...candidates.filter((_, i) => !chosen.has(i)),
  ];
}

/** The part of a chunk with the most different question words, so a short excerpt shows the match. */
export function bestExcerpt(content: string, query: string, maxChars: number): string {
  if (content.length <= maxChars) {
    return content;
  }
  const wanted = new Set(words(query));
  const hits = [...content.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .map((m) => ({ at: m.index, word: m[0].toLowerCase() }))
    .filter((hit) => wanted.has(hit.word));
  let start = 0;
  let best = 0;
  for (const { at } of hits) {
    const from = Math.max(0, Math.min(at - EXCERPT_LEAD_CHARS, content.length - maxChars));
    const found = new Set(
      hits.filter((h) => h.at >= from && h.at + h.word.length <= from + maxChars).map((h) => h.word),
    ).size;
    // On a tie the later window wins: the match then stands first, with the text after it.
    if (found >= best) {
      best = found;
      start = from;
    }
  }
  return content.slice(start, start + maxChars);
}
