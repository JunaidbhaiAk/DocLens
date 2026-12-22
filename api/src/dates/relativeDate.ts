// "60 days before 31 March 2027" holds a full date that is not the date meant (F5 FR2). Pure.
// Inputs are lower-cased, single-spaced text. A false alarm only moves an item to "No exact date",
// except isRangeStart, which drops an expiry.
import { parseDate } from "./parseDate.js";

const UNIT = "(?:days?|weeks?|months?|years?|hours?|fortnights?|quarters?)\\b";
const OFFSET = new RegExp(`\\b${UNIT}.{0,120}?\\b(?:before|prior|preceding|ahead of|in advance|after|following)\\b`);
// "30 days of/from <date>", unless the date closes a range ("from 1 April to <date>").
const COUNTED_FROM = new RegExp(
  `\\b${UNIT}\\s+(?:of|from)\\b(?:(?!\\b(?:to|until|till|ending|expir\\w*)\\b).){0,80}$`,
);
// A notice deadline counted back from a date written earlier or later in the quote.
const NOTICE_COUNT = new RegExp(
  `\\b${UNIT}['’]?\\s*(?:(?:prior|written|advance)\\s+)*(?:notice|before|prior|in advance|preceding|earlier)\\b`,
);
// "the anniversary of 1 May" is a year or more away from 1 May.
const ANNIVERSARY = /\banniversary of\b.{0,60}$/;
// "<date>, less 60 days". "less than" is a length of time, not a subtraction.
const REDUCED = new RegExp(`\\b(?:less(?!\\s+than\\b)|minus)\\s+(?:[\\p{L}\\p{N}()-]+\\s+){0,3}?${UNIT}`, "u");
const SENTENCE_END = /(?<!\b(?:no|sch|cl|sec|art|para|approx))[.!?;]\s+/;

const START_WORD =
  /\b(?:(?:starts?|starting|commences?|commencing|begins?|beginning)(?:\s+(?:on|from))?|(?:effective|with effect|valid)\s+from)\s*:?\s*(?:the\s+)?$/;
// "expires on <date> - <date>": the first date is an end, whatever follows it.
const END_WORD = /\b(?:expir\w*|until|till|ends?|ending)(?:\s+date)?\s*(?::|on\b|at\b|is\b)?\s*(?:the\s+)?$/;
const RANGE_LINK =
  /^\s*,?\s*(?:(?:up to|to|until|till|through)(?:\s+and including)?\b|and\s+(?:(?:will|shall)\s+)?(?:ends?|expires?)\b(?:\s+on\b)?|[-–—])\s*(?:(?:on|the)\s+)?/;
const ONE_NUMERIC_DATE = /^\d{1,2}([./-])\d{1,2}\1\d{4}$/;

/** A full date, exact or ambiguous like 03/04/2027, stands at the very start of `text`. */
function opensWithDate(text: string): boolean {
  const words = text.split(" ", 5);
  return words.some((_, i) => {
    const phrase = words.slice(0, i + 1).join(" ").replace(/[.,;:)]+$/, "");
    const parsed = parseDate(phrase);
    return parsed.kind === "exact" ? parsed.index === 0 : ONE_NUMERIC_DATE.test(phrase);
  });
}

/** `before` leads up to the date and `after` follows it: is the date where a period starts? */
export function isRangeStart(before: string, after: string): boolean {
  if (START_WORD.test(before)) return true;
  const link = RANGE_LINK.exec(after);
  return link !== null && !END_WORD.test(before) && opensWithDate(after.slice(link[0].length));
}

/** `before` is the source text that leads up to the date. */
export function isCountedFromDate(before: string): boolean {
  const sentence = (before.split(SENTENCE_END).at(-1) ?? "").replace(/\bon or (?:before|after)\b/g, "by");
  return OFFSET.test(sentence) || COUNTED_FROM.test(sentence) || ANNIVERSARY.test(sentence);
}

/** `from` is the source text that starts at the date. */
export function isReducedAfter(from: string): boolean {
  return REDUCED.test(from.split(SENTENCE_END)[0] ?? "");
}

export function isCountedNotice(quote: string): boolean {
  return NOTICE_COUNT.test(quote);
}
