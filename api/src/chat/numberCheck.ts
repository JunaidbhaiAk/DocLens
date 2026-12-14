import {
  buildSourceNumberSet,
  type ExtractedNumber,
  extractNumbers,
  hasMatchingNumber,
  parseNumberCandidates,
} from "./numberUtils.js";

export interface VerificationSourceInput {
  markerId: number;
  documentTitle: string;
  sectionPath: string | null;
  content: string;
}

export interface FlaggedNumberItem {
  kind: "not_found" | "bad_calculation";
  raw: string;
  excerpt: string;
  reason: string;
  citationMarkers: number[];
  unambiguous: boolean;
}

export interface VerificationSummary {
  totalNumbers: number;
  unverifiedCount: number;
  badCalculations: number;
  items: FlaggedNumberItem[];
}

interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

const NON_SENTENCE_ABBREVS = new Set([
  "rs",
  "re",
  "inr",
  "usd",
  "eur",
  "gbp",
  "cr",
  "lk",
  "no",
  "nos",
  "fig",
  "figs",
  "sec",
  "secs",
  "approx",
  "min",
  "max",
  "avg",
  "est",
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "ave",
  "rd",
  "vs",
  "dept",
  "vol",
  "ed",
  "pp",
  "p",
  "ref",
]);

function isNonBreakingDot(text: string, dotIdx: number, startIdx: number, endIdx: number): boolean {
  const prev = dotIdx > startIdx ? text[dotIdx - 1] ?? "" : "";
  const next = dotIdx + 1 < endIdx ? text[dotIdx + 1] ?? "" : "";
  const prevTwo = dotIdx - 1 > startIdx ? text[dotIdx - 2] ?? "" : "";

  // Decimal dot inside number (2.5)
  if (/\d/.test(prev) && /\d/.test(next)) {
    return true;
  }

  // Multi-dot abbreviations like "e.g.", "i.e.", "p.m.", "U.S."
  if (/[A-Za-z]/.test(prev) && prevTwo === ".") {
    return true;
  }

  // Known currency/title/label abbreviations followed by more content on the same line (e.g., "Rs. 1,200", "Dr. Rao")
  if (/[A-Za-z]/.test(prev)) {
    let wordStart = dotIdx - 1;
    while (wordStart > startIdx && /[A-Za-z]/.test(text[wordStart - 1] ?? "")) {
      wordStart -= 1;
    }
    const word = text.slice(wordStart, dotIdx).toLowerCase();
    const restOfLine = text.slice(dotIdx + 1, endIdx).trimStart();
    if (restOfLine.length > 0 && NON_SENTENCE_ABBREVS.has(word)) {
      return true;
    }
    if (
      restOfLine.length > 0 &&
      (word === "etc" || word === "inc" || word === "ltd" || word === "co" || word === "corp") &&
      /^[\da-z(₹$€£+\-*/=]/.test(restOfLine)
    ) {
      return true;
    }
  }

  return false;
}

export function splitSentencesWithOffsets(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const lineSplit = /\n+/g;
  let lineStart = 0;

  const pushChunk = (rawStart: number, rawEnd: number) => {
    const slice = text.slice(rawStart, rawEnd);
    const trimmedLeft = slice.length - slice.trimStart().length;
    const trimmedRight = slice.length - slice.trimEnd().length;
    const start = rawStart + trimmedLeft;
    const end = rawEnd - trimmedRight;
    if (start < end) {
      spans.push({ text: text.slice(start, end), start, end });
    }
  };

  const splitLine = (startIdx: number, endIdx: number) => {
    let cursor = startIdx;
    for (let i = startIdx; i < endIdx; i++) {
      const ch = text[i];
      if (ch !== "." && ch !== "!" && ch !== "?") continue;

      const prev = i > startIdx ? text[i - 1] : "";
      const prevTwo = i - 1 >= startIdx ? text[i - 2] : "";
      const next = i + 1 < endIdx ? text[i + 1] : "";

      // Skip decimal/abbreviation dots and Markdown ordered list prefixes (1. )
      if (ch === "." && isNonBreakingDot(text, i, startIdx, endIdx)) continue;
      if (ch === "." && /\d/.test(prev ?? "") && (!prevTwo || /[\s\n]/.test(prevTwo))) {
        const prefix = text.slice(cursor, i).trim();
        if (/^\d+$/.test(prefix)) continue;
      }

      if (i + 1 === endIdx || /\s/.test(next ?? "")) {
        pushChunk(cursor, i + 1);
        cursor = i + 1;
      }
    }
    if (cursor < endIdx) {
      pushChunk(cursor, endIdx);
    }
  };

  let m: RegExpExecArray | null;
  while ((m = lineSplit.exec(text)) !== null) {
    if (m.index > lineStart) {
      splitLine(lineStart, m.index);
    }
    lineStart = m.index + m[0].length;
  }
  if (lineStart < text.length) {
    splitLine(lineStart, text.length);
  }

  return spans;
}

function extractMarkers(sentence: string): number[] {
  const markers: number[] = [];
  const regex = /\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(sentence)) !== null) {
    const val = Number(m[1]);
    if (Number.isInteger(val) && !markers.includes(val)) {
      markers.push(val);
    }
  }
  return markers;
}

function countDecimals(rawNumber: string): number {
  const commaCount = (rawNumber.match(/,/g) ?? []).length;
  const dotCount = (rawNumber.match(/\./g) ?? []).length;
  const lastDot = rawNumber.lastIndexOf(".");
  const lastComma = rawNumber.lastIndexOf(",");

  if (dotCount === 1 && lastDot > lastComma) {
    return rawNumber.length - lastDot - 1;
  }
  if (commaCount === 1 && dotCount === 0) {
    const after = rawNumber.slice(lastComma + 1);
    return after.length !== 3 ? after.length : 0;
  }
  return 0;
}

function evalArithmeticTokens(tokens: Array<number | "+" | "-" | "*" | "/">): number | null {
  if (tokens.length < 3 || tokens.length % 2 === 0) return null;

  const firstPass: Array<number | "+" | "-"> = [];
  let current = tokens[0];
  if (typeof current !== "number") return null;

  for (let i = 1; i < tokens.length; i += 2) {
    const op = tokens[i];
    const rhs = tokens[i + 1];
    if (typeof rhs !== "number") return null;
    if (op === "*") {
      current *= rhs;
    } else if (op === "/") {
      if (rhs === 0) return null;
      current /= rhs;
    } else if (op === "+" || op === "-") {
      firstPass.push(current, op);
      current = rhs;
    } else {
      return null;
    }
  }
  firstPass.push(current);

  let total = firstPass[0] as number;
  for (let i = 1; i < firstPass.length; i += 2) {
    const op = firstPass[i];
    const rhs = firstPass[i + 1] as number;
    total = op === "+" ? total + rhs : total - rhs;
  }
  return Number.isFinite(total) ? total : null;
}

function evaluateCalculationClause(sentence: string): {
  rhsNumber: ExtractedNumber;
  rhsStartInSentence: number;
  expected: number;
  isCorrect: boolean;
} | null {
  const eqIdx = sentence.lastIndexOf("=");
  if (eqIdx === -1) return null;

  const lhsRaw = sentence.slice(0, eqIdx);
  const rhsRaw = sentence.slice(eqIdx + 1);

  const rhsNums = extractNumbers(rhsRaw);
  const rhsFirst = rhsNums[0];
  if (!rhsFirst) return null;

  // Strip citation tags and Markdown emphasis so "**1,200**" or hyphenated prose doesn't corrupt operators
  const lhsClean = lhsRaw
    .replace(/\[\d+\]/g, " ")
    .replace(/\*\*/g, " ")
    .replace(/(^|\s)\*([^*\n]+?)\*(?=\s|$|[.,;:!?])/g, "$1$2")
    .replace(/×/g, "*")
    .replace(/÷/g, "/");

  const tokenRegex = /(\d(?:[\d.,]*\d)?)|([+\-*/xX])/g;
  const tokens: Array<number | "+" | "-" | "*" | "/"> = [];
  let expectOp = false;
  let m: RegExpExecArray | null;

  while ((m = tokenRegex.exec(lhsClean)) !== null) {
    if (m[1]) {
      const parsed = parseNumberCandidates(m[1]);
      if (!parsed) continue;
      if (expectOp) {
        // Unrelated text between numbers reset the expression; start fresh from this operand
        tokens.length = 0;
      }
      tokens.push(parsed.primary);
      expectOp = true;
    } else if (m[2] && expectOp) {
      const idx = m.index;
      const before = idx > 0 ? lhsClean[idx - 1] ?? "" : "";
      const after = idx + 1 < lhsClean.length ? lhsClean[idx + 1] ?? "" : "";
      const rawOp = m[2];
      // Ignore hyphens inside words (per-day) and 'x' inside words (max, excl)
      if (rawOp.toLowerCase() === "x" && (/[A-Za-z]/.test(before) || /[A-Za-z]/.test(after))) {
        continue;
      }
      if (/[A-Za-z]/.test(before) && /[A-Za-z]/.test(after)) {
        continue;
      }
      const op = rawOp.toLowerCase() === "x" ? "*" : (rawOp as "+" | "-" | "*" | "/");
      tokens.push(op);
      expectOp = false;
    }
  }

  if (tokens.length < 3 || tokens.length % 2 === 0) return null;
  const expected = evalArithmeticTokens(tokens);
  if (expected === null) return null;

  const decimals = countDecimals(rhsFirst.raw);
  const factor = 10 ** decimals;
  const roundedExpected = Math.round(expected * factor) / factor;
  const tolerance = 1e-6 + 0.5 / factor;
  const isCorrect = Math.abs(expected - rhsFirst.primary) <= tolerance ||
    Math.abs(roundedExpected - rhsFirst.primary) <= 1e-6;

  return {
    rhsNumber: rhsFirst,
    rhsStartInSentence: eqIdx + 1 + rhsFirst.start,
    expected: roundedExpected,
    isCorrect,
  };
}

function formatComputedValue(val: number): string {
  return Number.isInteger(val)
    ? val.toLocaleString("en-US")
    : val.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function buildExcerpt(sentence: string): string {
  const clean = sentence.replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim();
  return clean.length > 100 ? `${clean.slice(0, 97)}...` : clean;
}

export function verifyAnswerNumbers(
  content: string,
  sources: VerificationSourceInput[],
): VerificationSummary | null {
  if (!content.trim() || sources.length === 0) {
    return null;
  }

  const sourceByMarker = new Map<number, VerificationSourceInput>();
  const poolByMarker = new Map<number, number[]>();
  for (const src of sources) {
    sourceByMarker.set(src.markerId, src);
    poolByMarker.set(src.markerId, buildSourceNumberSet([src]));
  }
  const allPool = buildSourceNumberSet(sources);

  const allExtracted = extractNumbers(content);
  if (allExtracted.length === 0) {
    return null;
  }

  // Count how many times each raw number string appears outside brackets/lists
  const rawCounts = new Map<string, number>();
  for (const num of allExtracted) {
    rawCounts.set(num.raw, (rawCounts.get(num.raw) ?? 0) + 1);
  }

  const sentences = splitSentencesWithOffsets(content);
  const items: FlaggedNumberItem[] = [];
  let totalNumbers = 0;
  let unverifiedCount = 0;
  let badCalculations = 0;

  for (const span of sentences) {
    const markers = extractMarkers(span.text).filter((id) => sourceByMarker.has(id));
    const pool =
      markers.length > 0
        ? markers.flatMap((id) => poolByMarker.get(id) ?? [])
        : allPool;

    const calc = evaluateCalculationClause(span.text);
    const nums = extractNumbers(span.text);
    totalNumbers += nums.length;

    for (const num of nums) {
      if (calc && num.start === calc.rhsStartInSentence && num.raw === calc.rhsNumber.raw) {
        if (!calc.isCorrect) {
          badCalculations += 1;
          items.push({
            kind: "bad_calculation",
            raw: num.raw,
            excerpt: buildExcerpt(span.text),
            reason: `Calculation doesn't add up: we get ${formatComputedValue(calc.expected)}`,
            citationMarkers: markers.length > 0 ? markers : sources.map((s) => s.markerId),
            unambiguous: (rawCounts.get(num.raw) ?? 0) === 1,
          });
        }
        continue;
      }

      if (!hasMatchingNumber(pool, num)) {
        unverifiedCount += 1;
        const reason =
          markers.length === 1
            ? `Not found in cited source [${markers[0]}]`
            : "Not found in cited sources";
        items.push({
          kind: "not_found",
          raw: num.raw,
          excerpt: buildExcerpt(span.text),
          reason,
          citationMarkers: markers.length > 0 ? markers : sources.map((s) => s.markerId),
          unambiguous: (rawCounts.get(num.raw) ?? 0) === 1,
        });
      }
    }
  }

  if (totalNumbers === 0) {
    return null;
  }

  return {
    totalNumbers,
    unverifiedCount,
    badCalculations,
    items,
  };
}
