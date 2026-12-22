import {
  findQuoteLocation,
  normalizeTableFriendly,
  normalizeText,
  titleNumbersMatchQuote,
  type WatchOutSourceUnit,
} from "../ingestion/watchOuts.js";
import type { KeyDateTypeName } from "./dates.types.js";
import type { RawKeyDate } from "./keyDates.schema.js";
import { monthsNamed, parseDate } from "./parseDate.js";
import { isCountedFromDate, isCountedNotice, isRangeStart, isReducedAfter } from "./relativeDate.js";

export const MAX_KEY_DATES = 50;

export interface VerifiedKeyDate {
  type: KeyDateTypeName;
  title: string;
  quote: string;
  page: number | null;
  sectionPath: string | null;
  dateText: string;
  date: string | null;
}

/** Where `part` stands in `text` as whole words, so "5 March" is not found inside "15 March". */
function wholeMatches(text: string, part: string): number[] {
  const wordChar = /[\p{L}\p{N}]/u;
  const cuts = (a = "", b = "") => wordChar.test(a) && wordChar.test(b);
  const positions: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    if (!cuts(text[at - 1], part[0]) && !cuts(part.at(-1), text[at + part.length])) {
      positions.push(at);
    }
  }
  return positions;
}

const NORMALIZERS = [normalizeText, normalizeTableFriendly];

interface SourceText {
  unit: WatchOutSourceUnit;
  /** One per normalizer: the two forms a quote can match. */
  forms: string[];
}

/** A place where the quote stands in the document. */
interface Context {
  unit: WatchOutSourceUnit;
  text: string;
  at: number;
  /** The quote in the same form as `text`. */
  quote: string;
  form: (value: string) => string;
}

/** Each unit, then each pair of neighbours, normalized once per document. */
function sourceTexts(units: WatchOutSourceUnit[]): SourceText[] {
  const pairs = units.slice(1).map((next, i) => ({ unit: units[i]!, text: `${units[i]!.text} ${next.text}` }));
  return [...units.map((unit) => ({ unit, text: unit.text })), ...pairs].map(({ unit, text }) => ({
    unit,
    forms: NORMALIZERS.map((normalize) => normalize(text)),
  }));
}

/** Whole-word places only, in document order, single units before pairs. */
function quoteContexts(quote: string, sources: SourceText[]): Context[] {
  return sources.flatMap(({ unit, forms }) =>
    NORMALIZERS.flatMap((form, i) => {
      const [text, part] = [forms[i]!, form(quote)];
      return wholeMatches(text, part).map((at) => ({ unit, text, at, quote: part, form }));
    }),
  );
}

/**
 * The model sometimes lists the start of a period as its expiry. Every place must read as a start:
 * if the same date also stands elsewhere as something else, the doubt keeps the item.
 */
function isStartDate(cand: RawKeyDate, contexts: Context[]): boolean {
  const places = contexts.flatMap(({ text, at, quote, form }) => {
    const dateText = form(cand.dateText);
    return wholeMatches(quote, dateText).map((position) => {
      const start = at + position;
      return isRangeStart(text.slice(0, start), text.slice(start + dateText.length));
    });
  });
  return places.length > 0 && places.every(Boolean);
}

/** The exact date, or null when there is any doubt. */
function exactDate(cand: RawKeyDate, contexts: Context[]): string | null {
  const parsed = parseDate(normalizeText(cand.dateText));
  if (parsed.kind !== "exact" || parsed.date !== cand.date) return null;
  if (cand.type === "NOTICE_DEADLINE" && isCountedNotice(normalizeText(cand.quote))) return null;

  // Read from the document, so a quote trimmed of "60 days before" or "less 60 days" is still caught.
  const counted = contexts.some(({ text, at, quote, form }) =>
    wholeMatches(quote, form(cand.dateText)).some((position) => {
      const dateAt = at + position + parsed.index;
      return isCountedFromDate(text.slice(0, dateAt)) || isReducedAfter(text.slice(dateAt));
    }),
  );
  return counted ? null : parsed.date;
}

/**
 * A date the quote does not hold must never be shown, 31 February does not exist, and a date with
 * no other word says nothing about what it is.
 */
function hasRealDateText(cand: RawKeyDate): boolean {
  const [quote, dateText] = [normalizeText(cand.quote), normalizeText(cand.dateText)];
  return (
    wholeMatches(quote, dateText).length > 0 &&
    /\p{L}/u.test(quote.replace(dateText, "")) &&
    parseDate(dateText).kind !== "impossible"
  );
}

function titleAgrees(title: string, quote: string, date: string | null): boolean {
  if (!titleNumbersMatchQuote(title, quote)) return false;
  // Numbers alone would let "15 April" stand over a quote that says 15 March.
  const months = new Set(monthsNamed(quote));
  if (date) months.add(Number(date.slice(5, 7)));
  return monthsNamed(title).every((month) => months.has(month));
}

function isRepeat(item: VerifiedKeyDate, kept: VerifiedKeyDate): boolean {
  const [a, b] = [normalizeText(item.quote), normalizeText(kept.quote)];
  return (
    item.type === kept.type &&
    normalizeText(item.dateText) === normalizeText(kept.dateText) &&
    (a.includes(b) || b.includes(a))
  );
}

function verifyOne(
  cand: RawKeyDate,
  units: WatchOutSourceUnit[],
  sources: SourceText[],
): VerifiedKeyDate | null {
  // Two words, not watch-outs' three: documents often write just "Expiry: 31/03/2027".
  if (!findQuoteLocation(cand.quote, units, 2) || !hasRealDateText(cand)) return null;
  const contexts = quoteContexts(cand.quote, sources);
  // No whole-word occurrence: the quote was cut inside a word or number.
  const location = contexts[0]?.unit;
  if (!location) return null;
  // Dropped, not left undated: a start shown as an expiry is wrong with or without a day.
  if (cand.type === "EXPIRY" && isStartDate(cand, contexts)) return null;

  const date = exactDate(cand, contexts);
  if (!titleAgrees(cand.title, cand.quote, date)) return null;
  return {
    type: cand.type,
    title: cand.title,
    quote: cand.quote,
    page: location.page,
    sectionPath: location.sectionPath,
    dateText: cand.dateText,
    date,
  };
}

export function verifyKeyDates(
  candidates: RawKeyDate[],
  units: WatchOutSourceUnit[],
): { items: VerifiedKeyDate[]; capped: boolean } {
  const items: VerifiedKeyDate[] = [];
  const sources = sourceTexts(units);
  for (const cand of candidates) {
    const item = verifyOne(cand, units, sources);
    if (item && !items.some((kept) => isRepeat(item, kept))) items.push(item);
  }
  return { items: items.slice(0, MAX_KEY_DATES), capped: items.length > MAX_KEY_DATES };
}
