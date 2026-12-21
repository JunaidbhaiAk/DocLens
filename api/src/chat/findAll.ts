import { z } from "zod";
import type { RawFindAllItem } from "../lib/llm.js";
import { normalizeText as foldLookAlikes } from "../lib/normalizeText.js";
import type { RetrievedChunk } from "./retrieval.js";

// Pure helpers for Find all (F3, REQUIREMENTS 7.7). No I/O: the scan itself lives in findAll.service.ts.

/** About 6k tokens or 12 chunks per FAST call (docs/decisions.md): small enough to keep quotes exact. */
export const MAX_BATCH_CHUNKS = 12;
export const MAX_BATCH_TOKENS = 6000;
// The <source ...> wrapper around each chunk, in tokens.
const SOURCE_WRAPPER_TOKENS = 40;
const MIN_QUOTE_CHARS = 3;

const tokens = (text: string): number => Math.ceil(text.length / 4);

// ---------- list-question hint (FR1) ----------

const LIST_QUESTION_REGEX =
  /\b(?:list (?:of )?(?:all|every)|(?:list|name|enumerate|show|give)\b.{0,20}\ball\b|all the|all of the|what are all|find all|every|each|how many|which (?:documents|files|contracts|policies))\b/i;

/** Only decides whether the "may be incomplete" hint shows. It never switches modes by itself. English only in v1. */
export function isListQuestion(question: string): boolean {
  return LIST_QUESTION_REGEX.test(question);
}

// ---------- batching ----------

export function makeBatches(
  chunks: RetrievedChunk[],
  maxChunks = MAX_BATCH_CHUNKS,
  maxTokens = MAX_BATCH_TOKENS,
): RetrievedChunk[][] {
  const batches: RetrievedChunk[][] = [];
  let current: RetrievedChunk[] = [];
  let currentTokens = 0;
  for (const chunk of chunks) {
    const cost = tokens(chunk.content) + SOURCE_WRAPPER_TOKENS;
    if (current.length > 0 && (current.length >= maxChunks || currentTokens + cost > maxTokens)) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(chunk);
    currentTokens += cost;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

// ---------- verbatim check ----------

function normalizeQuote(text: string): string {
  return foldLookAlikes(text)
    .toLowerCase()
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTableFriendly(text: string): string {
  return normalizeQuote(text)
    .replace(/\s*\|\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The quote must appear in the chunk after case, whitespace, markdown-emphasis and table-pipe normalization. */
export function isVerbatimQuote(quote: string, chunkContent: string): boolean {
  const norm = normalizeQuote(quote);
  if (norm.length < MIN_QUOTE_CHARS) {
    return false;
  }
  if (includesAtWordEdges(normalizeQuote(chunkContent), norm)) {
    return true;
  }
  return includesAtWordEdges(normalizeTableFriendly(chunkContent), normalizeTableFriendly(quote));
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Plain `includes` would accept "10 days" inside "110 days" or "1,000" inside "21,000". A quote that
 * starts (or ends) with a letter or digit must not continue a longer word or number at that edge.
 * Every occurrence is checked, not only the first.
 */
function includesAtWordEdges(haystack: string, needle: string): boolean {
  if (needle.length === 0) {
    return false;
  }
  const startsAlnum = LETTER_OR_DIGIT.test(needle.charAt(0));
  const endsAlnum = LETTER_OR_DIGIT.test(needle.charAt(needle.length - 1));
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) {
      return false;
    }
    const before = haystack.charAt(at - 1);
    const after = haystack.charAt(at + needle.length);
    const startOk = !startsAlnum || at === 0 || !LETTER_OR_DIGIT.test(before);
    const endOk = !endsAlnum || at + needle.length >= haystack.length || !LETTER_OR_DIGIT.test(after);
    if (startOk && endOk) {
      return true;
    }
    from = at + 1;
  }
  return false;
}

// ---------- items ----------

export interface FindAllItem {
  label: string;
  quote: string;
  /** The chunk the quote is verbatim in comes first; merged duplicates add their chunks after it. */
  sources: RetrievedChunk[];
}

/** Keeps the items whose sourceId names a chunk of this batch (1-based) that really contains the quote. */
export function verifyBatchItems(raw: RawFindAllItem[], batch: RetrievedChunk[]): FindAllItem[] {
  const verified: FindAllItem[] = [];
  for (const item of raw) {
    const chunk = batch[item.sourceId - 1];
    if (!chunk || !isVerbatimQuote(item.quote, chunk.content)) {
      continue;
    }
    verified.push({ label: item.label.trim(), quote: item.quote.trim(), sources: [chunk] });
  }
  return verified;
}

// Containment is only a duplicate when the shorter quote is most of the longer one, or long on its
// own: "30 days" inside "Claims must be filed within 30 days of loss" is a different item.
const CONTAINMENT_MIN_RATIO = 0.8;
const CONTAINMENT_MIN_CHARS = 40;

function sameItemText(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!long.includes(short)) {
    return false;
  }
  return short.length >= CONTAINMENT_MIN_CHARS || short.length >= long.length * CONTAINMENT_MIN_RATIO;
}

/**
 * Duplicates merge within one document only: the same normalized quote, or one quote inside the
 * other (see sameItemText). The same text in two documents stays two items, so "which documents
 * mention X?" cites every document. A merged item keeps every source chunk and the longer quote
 * (first source = the chunk that quote is verbatim in). Order is first seen, so callers pass items in
 * reading order.
 */
export function mergeItems(items: FindAllItem[]): FindAllItem[] {
  const merged: Array<{ item: FindAllItem; norm: string }> = [];
  for (const item of items) {
    const norm = normalizeTableFriendly(item.quote);
    const documentId = item.sources[0]?.documentId;
    const target = merged.find(
      (m) => m.item.sources[0]?.documentId === documentId && sameItemText(m.norm, norm),
    );
    if (!target) {
      merged.push({ item: { ...item, sources: [...item.sources] }, norm });
      continue;
    }
    const longer = norm.length > target.norm.length && norm.includes(target.norm);
    // The kept quote's own chunk must stay the first source.
    const ordered = longer ? [...item.sources, ...target.item.sources] : [...target.item.sources, ...item.sources];
    const unique = ordered.filter((s, i) => ordered.findIndex((o) => o.chunkId === s.chunkId) === i);
    if (longer) {
      target.item = { label: item.label || target.item.label, quote: item.quote, sources: unique };
      target.norm = norm;
    } else {
      target.item.sources = unique;
    }
  }
  return merged.map((m) => m.item);
}

/** One answer source per item: the quote is the content, the rest comes from its first source chunk. */
export function itemToSource(item: FindAllItem): RetrievedChunk {
  const primary = item.sources[0];
  if (!primary) {
    throw new Error("Find all item without a source");
  }
  return { ...primary, content: item.quote };
}

// ---------- coverage receipt (FR6) ----------

export const storedCoverageSchema = z.object({
  read: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  documents: z.number().int().nonnegative(),
  documentIds: z.array(z.string()),
  itemsFound: z.number().int().nonnegative(),
  itemsShown: z.number().int().nonnegative(),
});

/** Counts and document ids only, never text (REQUIREMENTS section 4). */
export type StoredCoverage = z.infer<typeof storedCoverageSchema>;

export interface CoverageDto extends StoredCoverage {
  receipt: string;
  incomplete: boolean;
}

const fmt = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string): string => `${fmt(n)} ${n === 1 ? one : many}`;

export function coverageReceipt(c: StoredCoverage): string {
  const incomplete = c.read < c.total;
  const capped = c.total - c.read - c.failed > 0;
  // Rounded like the spec's example (400 of 1,260 is 32%), but a partial read never shows 100%.
  const percent = c.total === 0 ? 100 : Math.min(incomplete ? 99 : 100, Math.round((c.read / c.total) * 100));
  const passages = `${fmt(c.read)} of ${fmt(c.total)} ${c.total === 1 ? "passage" : "passages"}`;
  const found = `Found ${plural(c.itemsFound, "item", "items")}.`;
  const parts: string[] = [];

  if (!incomplete) {
    parts.push(`Read ${passages} in ${plural(c.documents, "document", "documents")}.`, found);
  } else if (!capped) {
    parts.push(`Read ${passages} (${percent}%).`, `${fmt(c.failed)} couldn't be read right now.`);
  } else {
    parts.push(`Read ${passages} (${percent}%) in ${plural(c.documents, "document", "documents")}.`, found);
    if (c.failed > 0) {
      parts.push(`${fmt(c.failed)} couldn't be read right now.`);
    }
  }
  if (incomplete) {
    parts.push("The list may be incomplete.");
  }
  if (c.itemsShown < c.itemsFound) {
    parts.push(`Showing ${fmt(c.itemsShown)} of ${fmt(c.itemsFound)} items found.`);
  }
  return parts.join(" ");
}

export function toCoverageDto(raw: unknown): CoverageDto | null {
  const parsed = storedCoverageSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  return {
    ...parsed.data,
    receipt: coverageReceipt(parsed.data),
    incomplete: parsed.data.read < parsed.data.total,
  };
}
