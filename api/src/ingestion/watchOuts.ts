import { z } from "zod";
import { extractNumbers, numbersEqual } from "../chat/numberUtils.js";
import type { RawWatchOutCandidate } from "../lib/llm.js";
import type { ParsedPage } from "./types.js";
import { findNumberDifference, jaccardSimilarity, tokenizeWords } from "./versionDiffExtract.js";

export const WATCH_OUT_CATEGORIES = [
  "NOT_COVERED",
  "COSTS_AND_PENALTIES",
  "DEADLINES",
  "RENEWALS_AND_LOCK_INS",
  "YOUR_OBLIGATIONS",
  "LIMITS_AND_CAPS",
] as const;

export type WatchOutCategory = (typeof WATCH_OUT_CATEGORIES)[number];

export interface WatchOutSourceUnit {
  page: number | null;
  sectionPath: string | null;
  text: string;
  unitIndex: number;
}

export interface WatchOutItem {
  id: string;
  category: WatchOutCategory;
  title: string;
  quote: string;
  page: number | null;
  sectionPath: string | null;
  keyFigures: string[];
  limitsQuote: string | null;
  limitsPage: number | null;
  question: string;
  changeStatus: "NEW" | "CHANGED" | null;
  previousFigure: string | null;
  changedFigure: string | null;
}

export interface DocumentWatchOutsData {
  status: "READY" | "UNAVAILABLE";
  items: WatchOutItem[];
  totalFound: number;
  cappedAtPages: number | null;
  versionNumber: number;
  generatedAt: string;
}

export const storedWatchOutItemSchema = z.object({
  id: z.string(),
  category: z.enum(WATCH_OUT_CATEGORIES),
  title: z.string(),
  quote: z.string(),
  page: z.number().int().positive().nullable(),
  sectionPath: z.string().nullable(),
  keyFigures: z.array(z.string()),
  limitsQuote: z.string().nullable(),
  limitsPage: z.number().int().positive().nullable(),
  question: z.string(),
  changeStatus: z.enum(["NEW", "CHANGED"]).nullable().optional(),
  previousFigure: z.string().nullable().optional(),
  changedFigure: z.string().nullable().optional(),
});

export const storedWatchOutsSchema = z.object({
  status: z.enum(["READY", "UNAVAILABLE"]),
  items: z.array(storedWatchOutItemSchema),
  totalFound: z.number().int().nonnegative(),
  cappedAtPages: z.number().int().positive().nullable(),
  versionNumber: z.number().int().positive().optional(),
  generatedAt: z.string(),
});

export const MAX_STORED_WATCH_OUTS = 30;
const MAX_SCAN_CHARS = 200_000;
const ADVICE_OR_ALARM_REGEX =
  /\b(?:you should|we recommend|we advise|bad contract|unfair contract)\b|\brisky\s*!/i;
const MONEY_HINT_REGEX = /[$₹€£]|\bRs\.?\s*\d|\b(?:USD|INR|EUR|GBP)\b/i;
const TIME_OR_PCT_REGEX = /\d\s*(?:%|days?|weeks?|months?|years?|hrs?|hours?)\b|\b\d+-(?:day|week|month|year)\b/i;
const PROMINENT_FIGURE_REGEX =
  /(?:Rs\.?\s*|[$₹€£]\s*)\d(?:[\d.,]*\d)?(?:\s*(?:per\s+\w+))?|\d(?:[\d.,]*\d)?\s*(?:%|days?|weeks?|months?|years?|hrs?|hours?)|\b\d+-(?:day|week|month|year)\b/gi;

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeTableFriendly(text: string): string {
  return normalizeText(text).replace(/\s*\|\s*/g, " ").replace(/\s+/g, " ").trim();
}

export function findQuoteLocation(
  quote: string,
  units: WatchOutSourceUnit[],
  minWords = 3,
): { page: number | null; sectionPath: string | null; unitIndex: number } | null {
  const norm = normalizeText(quote);
  const normWords = norm.split(/\s+/).filter(Boolean);
  if (norm.length < 10 || normWords.length < minWords) {
    return null;
  }
  const tableNorm = normalizeTableFriendly(quote);

  for (const unit of units) {
    const unitNorm = normalizeText(unit.text);
    if (unitNorm.includes(norm)) {
      return { page: unit.page, sectionPath: unit.sectionPath, unitIndex: unit.unitIndex };
    }
    if (normalizeTableFriendly(unit.text).includes(tableNorm)) {
      return { page: unit.page, sectionPath: unit.sectionPath, unitIndex: unit.unitIndex };
    }
  }

  for (let i = 0; i < units.length - 1; i++) {
    const first = units[i]!;
    const second = units[i + 1]!;
    const joined = `${first.text} ${second.text}`;
    if (normalizeText(joined).includes(norm) || normalizeTableFriendly(joined).includes(tableNorm)) {
      return { page: first.page, sectionPath: first.sectionPath, unitIndex: first.unitIndex };
    }
  }

  return null;
}

export function titleNumbersMatchQuote(title: string, quote: string): boolean {
  const titleNumbers = extractNumbers(title, { skipListPrefixes: true });
  if (titleNumbers.length === 0) {
    return true;
  }
  const quoteNumbers = extractNumbers(quote, { skipListPrefixes: false });
  if (quoteNumbers.length === 0) {
    return false;
  }
  return titleNumbers.every((tNum) =>
    quoteNumbers.some((qNum) => qNum.candidates.some((val) => numbersEqual(tNum.primary, val))),
  );
}

function validateKeyFigures(candidateFigures: string[], quote: string): string[] {
  const quoteNorm = normalizeText(quote);
  const quoteNumbers = extractNumbers(quote, { skipListPrefixes: false });
  const verified: string[] = [];
  const seen = new Set<string>();

  for (const fig of candidateFigures) {
    const trimmed = fig.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    const figNums = extractNumbers(trimmed, { skipListPrefixes: false });
    const textMatches = quoteNorm.includes(normalizeText(trimmed));
    const numbersMatch =
      figNums.length === 0
        ? textMatches
        : figNums.every((f) =>
            quoteNumbers.some((q) => q.candidates.some((v) => numbersEqual(f.primary, v))),
          );
    if (textMatches || (figNums.length > 0 && numbersMatch)) {
      verified.push(trimmed);
      seen.add(trimmed.toLowerCase());
    }
  }

  if (verified.length === 0) {
    const fallbackMatches = quote.match(PROMINENT_FIGURE_REGEX) ?? [];
    for (const raw of fallbackMatches.slice(0, 4)) {
      const cleaned = raw.replace(/\s+/g, " ").trim();
      if (cleaned && !seen.has(cleaned.toLowerCase())) {
        verified.push(cleaned);
        seen.add(cleaned.toLowerCase());
      }
    }
  }

  return verified.slice(0, 5);
}

function scoreImportance(quote: string, keyFigures: string[], hasLimitsLink: boolean): number {
  let score = 0;
  if (MONEY_HINT_REGEX.test(quote) || keyFigures.some((f) => MONEY_HINT_REGEX.test(f))) {
    score += 20;
  }
  if (TIME_OR_PCT_REGEX.test(quote) || keyFigures.some((f) => TIME_OR_PCT_REGEX.test(f))) {
    score += 10;
  }
  if (keyFigures.length > 0) {
    score += 5;
  }
  if (hasLimitsLink) {
    score += 4;
  }
  return score;
}

function buildDefaultQuestion(title: string): string {
  const cleaned = title.replace(/[.!?]+$/, "").trim();
  return `What does "${cleaned}" mean for me?`;
}

export function buildWatchOutInputFromPages(pages: ParsedPage[]): {
  body: string;
  units: WatchOutSourceUnit[];
  cappedAtPages: number | null;
} {
  const units: WatchOutSourceUnit[] = [];
  const parts: string[] = [];
  let charCount = 0;
  let cappedAtPages: number | null = null;
  let lastIncludedPage: number | null = null;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    const text = page.markdown.trim();
    if (!text) continue;

    const header = page.page !== null ? `[Page ${page.page}]` : "[Section]";
    const block = `${header}\n${text}`;
    if (charCount + block.length > MAX_SCAN_CHARS && parts.length > 0) {
      cappedAtPages = page.page !== null ? lastIncludedPage ?? page.page - 1 : null;
      break;
    }

    parts.push(block);
    charCount += block.length + 2;
    if (page.page !== null) {
      lastIncludedPage = page.page;
    }
    units.push({
      page: page.page,
      sectionPath: null,
      text,
      unitIndex: units.length,
    });
  }

  return { body: parts.join("\n\n"), units, cappedAtPages };
}

export function buildWatchOutInputFromChunks(
  chunks: Array<{ content: string; pageStart: number | null; sectionPath: string | null }>,
): { body: string; units: WatchOutSourceUnit[]; cappedAtPages: number | null; truncated: boolean } {
  const units: WatchOutSourceUnit[] = chunks
    .filter((c) => c.content.trim().length > 0)
    .map((c, idx) => ({
      page: c.pageStart,
      sectionPath: c.sectionPath,
      text: c.content,
      unitIndex: idx,
    }));

  const parts: string[] = [];
  let charCount = 0;
  let cappedAtPages: number | null = null;
  let lastPage: number | null = null;
  // Separate from cappedAtPages, which stays null for files without pages.
  let truncated = false;

  for (const unit of units) {
    const header =
      unit.page !== null
        ? `[Page ${unit.page}${unit.sectionPath ? ` · ${unit.sectionPath}` : ""}]`
        : `[Section${unit.sectionPath ? ` · ${unit.sectionPath}` : ""}]`;
    const block = `${header}\n${unit.text}`;
    if (charCount + block.length > MAX_SCAN_CHARS && parts.length > 0) {
      cappedAtPages = lastPage;
      truncated = true;
      break;
    }
    parts.push(block);
    charCount += block.length + 2;
    if (unit.page !== null) {
      lastPage = unit.page;
    }
  }

  return { body: parts.join("\n\n"), units, cappedAtPages, truncated };
}

export function verifyAndRankWatchOuts(
  candidates: RawWatchOutCandidate[],
  units: WatchOutSourceUnit[],
): WatchOutItem[] {
  const verified: Array<{ item: WatchOutItem; score: number; unitIndex: number }> = [];
  const seenQuotes = new Set<string>();

  for (const cand of candidates) {
    if (ADVICE_OR_ALARM_REGEX.test(cand.title) || cand.title.includes("!")) {
      continue;
    }
    const quoteLoc = findQuoteLocation(cand.quote, units);
    if (!quoteLoc) {
      continue;
    }
    const dedupKey = normalizeText(cand.quote);
    if (seenQuotes.has(dedupKey)) {
      continue;
    }
    if (!titleNumbersMatchQuote(cand.title, cand.quote)) {
      continue;
    }

    let limitsQuote: string | null = null;
    let limitsPage: number | null = null;
    if (cand.category === "NOT_COVERED" && cand.limitsQuote) {
      const limitsLoc = findQuoteLocation(cand.limitsQuote, units);
      if (limitsLoc) {
        limitsQuote = cand.limitsQuote.trim();
        limitsPage = limitsLoc.page;
      }
    }

    const keyFigures = validateKeyFigures(cand.keyFigures ?? [], cand.quote);
    seenQuotes.add(dedupKey);

    verified.push({
      item: {
        id: `wo-${verified.length + 1}`,
        category: cand.category,
        title: cand.title.trim(),
        quote: cand.quote.trim(),
        page: quoteLoc.page,
        sectionPath: quoteLoc.sectionPath,
        keyFigures,
        limitsQuote,
        limitsPage,
        question: cand.question?.trim() || buildDefaultQuestion(cand.title),
        changeStatus: null,
        previousFigure: null,
        changedFigure: null,
      },
      score: scoreImportance(cand.quote, keyFigures, limitsQuote !== null),
      unitIndex: quoteLoc.unitIndex,
    });
  }

  const categoryRank = new Map<WatchOutCategory, number>(
    WATCH_OUT_CATEGORIES.map((c, idx) => [c, idx]),
  );

  verified.sort((a, b) => {
    const catDiff = (categoryRank.get(a.item.category) ?? 99) - (categoryRank.get(b.item.category) ?? 99);
    if (catDiff !== 0) return catDiff;
    if (b.score !== a.score) return b.score - a.score;
    return a.unitIndex - b.unitIndex;
  });

  return verified.slice(0, MAX_STORED_WATCH_OUTS).map((entry, idx) => ({
    ...entry.item,
    id: `wo-${idx + 1}`,
  }));
}

export function annotateWatchOutsWithPrevious(
  newItems: WatchOutItem[],
  previousData: DocumentWatchOutsData | null,
): WatchOutItem[] {
  if (!previousData || previousData.status !== "READY") {
    return newItems;
  }

  const oldItems = previousData.items;
  const usedOld = new Set<number>();

  return newItems.map((item) => {
    const normNew = normalizeText(item.quote);
    const exactIdx = oldItems.findIndex(
      (old, idx) => !usedOld.has(idx) && normalizeText(old.quote) === normNew,
    );
    if (exactIdx !== -1) {
      usedOld.add(exactIdx);
      return { ...item, changeStatus: null, previousFigure: null, changedFigure: null };
    }

    const newWords = tokenizeWords(`${item.title} ${item.quote}`);
    let bestIdx = -1;
    let bestSim = 0;

    for (let i = 0; i < oldItems.length; i++) {
      if (usedOld.has(i)) continue;
      const old = oldItems[i]!;
      if (old.category !== item.category) continue;
      const sim = jaccardSimilarity(newWords, tokenizeWords(`${old.title} ${old.quote}`));
      if (sim >= 0.4 && sim > bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) {
      return { ...item, changeStatus: "NEW", previousFigure: null, changedFigure: null };
    }

    usedOld.add(bestIdx);
    const matchedOld = oldItems[bestIdx]!;
    const numDiff = findNumberDifference(matchedOld.quote, item.quote);
    if (numDiff) {
      return {
        ...item,
        changeStatus: "CHANGED",
        previousFigure: numDiff.oldRaw,
        changedFigure: numDiff.newRaw,
      };
    }

    return { ...item, changeStatus: null, previousFigure: null, changedFigure: null };
  });
}

export function parseStoredWatchOuts(raw: unknown): DocumentWatchOutsData | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const parsed = storedWatchOutsSchema.safeParse(raw);
  return parsed.success ? (parsed.data as DocumentWatchOutsData) : null;
}
