export interface ExtractedNumber {
  raw: string;
  start: number;
  end: number;
  primary: number;
  candidates: number[];
}

const TOKEN_REGEX = /\d(?:[\d.,]*\d)?/g;
const LIST_PREFIX_REGEX = /^[ \t]*(?:\d+[.)])\s+/gm;

export function numbersEqual(a: number, b: number): boolean {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-9 * scale;
}

export function parseNumberCandidates(raw: string): {
  primary: number;
  candidates: number[];
} | null {
  const cleaned = raw.trim();
  if (!cleaned || !/\d/.test(cleaned)) {
    return null;
  }

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  const commaCount = (cleaned.match(/,/g) ?? []).length;
  const dotCount = (cleaned.match(/\./g) ?? []).length;

  let normalized = cleaned;
  const extra: number[] = [];

  if (commaCount > 0 && dotCount > 0) {
    if (lastDot > lastComma) {
      // International grouping with decimal dot: 2,812,500.50
      normalized = cleaned.replace(/,/g, "");
    } else {
      // European grouping with decimal comma: 2.812.500,50
      normalized = cleaned.replace(/\./g, "").replace(",", ".");
    }
  } else if (commaCount > 1) {
    // Indian (28,12,500) or international (2,812,500) thousands grouping
    normalized = cleaned.replace(/,/g, "");
  } else if (dotCount > 1) {
    // European dot thousands grouping (2.812.500)
    normalized = cleaned.replace(/\./g, "");
  } else if (commaCount === 1) {
    const decimals = cleaned.slice(lastComma + 1);
    if (decimals.length === 3) {
      normalized = cleaned.replace(",", "");
      const euroAlt = Number(cleaned.replace(",", "."));
      if (Number.isFinite(euroAlt)) {
        extra.push(euroAlt);
      }
    } else {
      // European decimal comma (2,5 or 12,75)
      normalized = cleaned.replace(",", ".");
    }
  }

  const primary = Number(normalized);
  if (!Number.isFinite(primary)) {
    return null;
  }

  const candidates = [primary];
  for (const val of extra) {
    if (!candidates.some((c) => numbersEqual(c, val))) {
      candidates.push(val);
    }
  }

  return { primary, candidates };
}

function maskIgnoredRanges(text: string, skipListPrefixes: boolean): string {
  // Replace citation brackets [1][2] and optionally line-start list numbers (1. , 2) )
  // with spaces so character indices stay aligned 1:1 with original text.
  let masked = text.replace(/\[\d+\]/g, (m) => " ".repeat(m.length));
  if (skipListPrefixes) {
    masked = masked.replace(LIST_PREFIX_REGEX, (m) => " ".repeat(m.length));
  }
  return masked;
}

export function extractNumbers(
  text: string,
  options: { skipListPrefixes?: boolean } = {},
): ExtractedNumber[] {
  const masked = maskIgnoredRanges(text, options.skipListPrefixes ?? true);
  const results: ExtractedNumber[] = [];

  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_REGEX.exec(masked)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;

    // Skip single-digit inline version labels like "v2" or "v1" when directly prefixed by v/V.
    const prevChar = start > 0 ? text[start - 1] : "";
    if ((prevChar === "v" || prevChar === "V") && /^[0-9]+$/.test(raw)) {
      const beforeV = start > 1 ? text[start - 2] : "";
      if (!beforeV || /[\s([{-]/.test(beforeV)) {
        continue;
      }
    }

    const parsed = parseNumberCandidates(raw);
    if (!parsed) {
      continue;
    }

    results.push({
      raw,
      start,
      end,
      primary: parsed.primary,
      candidates: parsed.candidates,
    });
  }

  return results;
}

export function buildSourceNumberSet(sources: Array<{
  content: string;
  documentTitle?: string | null;
  sectionPath?: string | null;
}>): number[] {
  const values: number[] = [];
  for (const src of sources) {
    const fields = [src.content, src.documentTitle ?? "", src.sectionPath ?? ""];
    for (const field of fields) {
      if (!field) continue;
      for (const item of extractNumbers(field, { skipListPrefixes: false })) {
        for (const val of item.candidates) {
          values.push(val);
        }
      }
    }
  }
  return values;
}

export function hasMatchingNumber(pool: number[], target: ExtractedNumber): boolean {
  return target.candidates.some((cand) => pool.some((srcVal) => numbersEqual(srcVal, cand)));
}
