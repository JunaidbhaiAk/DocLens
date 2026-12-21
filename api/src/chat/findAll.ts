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
  if (normalizeQuote(chunkContent).includes(norm)) {
    return true;
  }
  return normalizeTableFriendly(chunkContent).includes(normalizeTableFriendly(quote));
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

function overlaps(a: string, b: string): boolean {
  return a.includes(b) || b.includes(a);
}

/**
 * Same normalized quote (any document), or the same document with one quote inside the other, is one
 * item. The item keeps every source chunk it came from and the longer quote (first source = the chunk
 * that quote is verbatim in). Order is first seen, so callers pass items in reading order.
 */
export function mergeItems(items: FindAllItem[]): FindAllItem[] {
  const merged: Array<{ item: FindAllItem; norm: string }> = [];
  for (const item of items) {
    const norm = normalizeTableFriendly(item.quote);
    const incomingDocs = new Set(item.sources.map((s) => s.documentId));
    const target = merged.find(
      (m) =>
        m.norm === norm ||
        (m.item.sources.some((s) => incomingDocs.has(s.documentId)) && overlaps(m.norm, norm)),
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
