// Code, not the model, reads the date (F5 FR2). Pure; never `new Date(string)` and no time zone.

export type ParsedDate =
  | { kind: "exact"; date: string; index: number }
  | { kind: "ambiguous" | "partial" | "none" | "impossible" };

const MONTH =
  "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)(?![a-z])";
const MONTH_KEYS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ORDINAL = "(?:st|nd|rd|th)?";
const YEAR = "(\\d{4}|\\d{2})(?!\\d)";
const REPEATING = /\b(?:every|each|daily|weekly|monthly|quarterly|annually|yearly|per\s+(?:month|year|annum))\b/i;

type Found = { kind: "exact"; date: string } | { kind: "ambiguous" | "partial" | "impossible" };

function monthNumber(name: string): number {
  return MONTH_KEYS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

export function isCalendarDay(year: number, month: number, day: number): boolean {
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= lengths[month - 1]!;
}

function toDate(year: string, month: number, day: number): Found {
  // "27" could be any century, so it is never exact.
  if (year.length !== 4) return { kind: "partial" };
  if (!isCalendarDay(Number(year), month, day)) return { kind: "impossible" };
  const pad = (n: number) => String(n).padStart(2, "0");
  return { kind: "exact", date: `${year}-${pad(month)}-${pad(day)}` };
}

function fromNumeric(first: number, second: number, year: string): Found {
  if (first > 12 && second > 12) return { kind: year.length === 4 ? "impossible" : "partial" };
  if (first > 12) return toDate(year, second, first);
  if (second > 12 || first === second) return toDate(year, first, second);
  return { kind: "ambiguous" };
}

// Order matters: a matched span is blanked so a later, looser pattern cannot read it again.
const PATTERNS: Array<[RegExp, (m: string[]) => Found]> = [
  [/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (m) => toDate(m[1]!, Number(m[2]), Number(m[3]))],
  [
    new RegExp(`(?<!\\d)(\\d{1,2})${ORDINAL}(?:\\s+day)?(?:\\s+of)?[\\s-]+${MONTH}\\.?[\\s,-]*(?:of\\s+)?${YEAR}`, "gi"),
    (m) => toDate(m[3]!, monthNumber(m[2]!), Number(m[1])),
  ],
  [
    new RegExp(`(?<![a-z])${MONTH}\\.?[\\s-]+(\\d{1,2})(?!\\d)${ORDINAL}(?:\\s*,\\s*|[\\s-]+)${YEAR}`, "gi"),
    (m) => toDate(m[3]!, monthNumber(m[1]!), Number(m[2])),
  ],
  [
    /(?<![\d./-])(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/-])(?!\.\d)/g,
    (m) => fromNumeric(Number(m[1]), Number(m[3]), m[4]!),
  ],
  [new RegExp(`(?<![a-z])${MONTH}\\.?,?\\s+(?:of\\s+)?\\d{4}(?!\\d)`, "gi"), () => ({ kind: "partial" })],
];

/** Months written as words. "may" is left out: it is usually the verb. */
export function monthsNamed(text: string): number[] {
  const matches = text.matchAll(new RegExp(`(?<![a-z])${MONTH}`, "gi"));
  return [...matches].map((m) => monthNumber(m[1]!)).filter((month) => month !== 5);
}

export function parseDate(text: string): ParsedDate {
  if (REPEATING.test(text)) return { kind: "none" };

  const found: Array<Found & { index: number }> = [];
  let rest = text;
  for (const [pattern, read] of PATTERNS) {
    for (const match of rest.matchAll(pattern)) {
      found.push({ ...read([...match] as string[]), index: match.index });
    }
    rest = rest.replace(pattern, (m) => " ".repeat(m.length));
  }

  if (found.some((f) => f.kind === "impossible")) return { kind: "impossible" };
  const first = found[0];
  if (!first) return { kind: monthsNamed(rest).length > 0 ? "partial" : "none" };
  if (first.kind !== "exact") return { kind: first.kind };
  // A second date, a range ("1-15 March 2027") or any other number leaves doubt.
  const agree = found.every((f) => f.kind === "exact" && f.date === first.date);
  if (!agree || /\d/.test(rest) || monthsNamed(rest).length > 0) return { kind: "ambiguous" };
  return first;
}
