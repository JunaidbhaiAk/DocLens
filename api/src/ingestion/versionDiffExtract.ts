import { splitSentencesWithOffsets } from "../chat/numberCheck.js";
import { extractNumbers, numbersEqual, parseNumberCandidates } from "../chat/numberUtils.js";

export interface DiffChunkInput {
  kind: "TEXT" | "TABLE";
  content: string;
  sectionPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  chunkIndex: number;
}

export interface DiffUnit {
  id: string;
  kind: "table_row" | "prose";
  text: string;
  normText: string;
  stripVersionNorm: string;
  rowKey: string | null;
  sectionPath: string | null;
  page: number | null;
  orderIndex: number;
  words: Set<string>;
}

export interface NumberSpan {
  raw: string;
  value: number;
}

const NUMBER_UNIT_REGEX =
  /[$₹€£]?\s*\d(?:[\d.,]*\d)?(?:\s*(?:%|days?|weeks?|months?|years?|hrs?|hours?|mins?|minutes?|am|pm))?/gi;

export function normalizeCompareText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripVersionLabelNoise(text: string): string {
  return normalizeCompareText(text)
    .replace(/\(\s*v\d+\s*\)/g, "(v#)")
    .replace(/\bversion\s+\d+\b/g, "version #")
    .replace(/\bv\d+\b/g, "v#");
}

export function tokenizeWords(text: string): Set<string> {
  const tokens = normalizeCompareText(text).match(/[a-z0-9]+/g) ?? [];
  return new Set(tokens);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const w of a) {
    if (b.has(w)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function parseTableUnits(
  chunk: DiffChunkInput,
  seenKeys: Set<string>,
  startOrder: number,
  side: "old" | "new",
): DiffUnit[] {
  const units: DiffUnit[] = [];
  const lines = chunk.content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed || !trimmed.includes("|")) continue;
    // Skip GFM separator row
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;

    // Skip GFM header row when immediately followed by separator row
    const nextTrimmed = (lines[i + 1] ?? "").trim();
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(nextTrimmed)) continue;

    const cells = trimmed
      .split("|")
      .map((c) => c.trim())
      .filter((_, idx, arr) => !(idx === 0 && arr[0] === "") && !(idx === arr.length - 1 && arr[idx] === ""));

    const normText = normalizeCompareText(cells.join(" | "));
    if (!normText) continue;

    const dedupKey = `table:${chunk.sectionPath ?? ""}:${normText}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const rowKey = cells[0] ? normalizeCompareText(cells[0]) : null;
    units.push({
      id: `${side}-${startOrder + units.length}`,
      kind: "table_row",
      text: trimmed,
      normText,
      stripVersionNorm: stripVersionLabelNoise(cells.join(" | ")),
      rowKey,
      sectionPath: chunk.sectionPath,
      page: chunk.pageStart,
      orderIndex: startOrder + units.length,
      words: tokenizeWords(cells.join(" ")),
    });
  }

  return units;
}

function parseProseUnits(
  chunk: DiffChunkInput,
  seenKeys: Set<string>,
  startOrder: number,
  side: "old" | "new",
): DiffUnit[] {
  const units: DiffUnit[] = [];
  const paragraphs = chunk.content.split(/\r?\n+/).map((p) => p.trim()).filter(Boolean);

  for (const para of paragraphs) {
    const isList = /^(?:[-*+•]|\d+[.)])\s+/.test(para);
    const segments = isList
      ? [para]
      : splitSentencesWithOffsets(para).map((s) => s.text.trim());

    for (const seg of segments) {
      if (seg.length < 3) continue;
      const normText = normalizeCompareText(seg);
      const dedupKey = `prose:${chunk.sectionPath ?? ""}:${normText}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      units.push({
        id: `${side}-${startOrder + units.length}`,
        kind: "prose",
        text: seg,
        normText,
        stripVersionNorm: stripVersionLabelNoise(seg),
        rowKey: null,
        sectionPath: chunk.sectionPath,
        page: chunk.pageStart,
        orderIndex: startOrder + units.length,
        words: tokenizeWords(seg),
      });
    }
  }

  return units;
}

export function extractDiffUnits(chunks: DiffChunkInput[], side: "old" | "new"): DiffUnit[] {
  const sorted = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const units: DiffUnit[] = [];
  const seenKeys = new Set<string>();

  for (const chunk of sorted) {
    const extracted =
      chunk.kind === "TABLE"
        ? parseTableUnits(chunk, seenKeys, units.length, side)
        : parseProseUnits(chunk, seenKeys, units.length, side);
    units.push(...extracted);
  }

  return units;
}

export function extractFormattedNumberSpans(text: string): NumberSpan[] {
  const spans: NumberSpan[] = [];
  const masked = text.replace(/\[\d+\]/g, " ");
  let m: RegExpExecArray | null;
  NUMBER_UNIT_REGEX.lastIndex = 0;

  while ((m = NUMBER_UNIT_REGEX.exec(masked)) !== null) {
    const raw = m[0].replace(/\s+/g, " ").trim();
    const numMatch = /\d(?:[\d.,]*\d)?/.exec(raw);
    if (!numMatch) continue;
    const parsed = parseNumberCandidates(numMatch[0]);
    if (!parsed) continue;
    spans.push({ raw, value: parsed.primary });
  }

  if (spans.length === 0) {
    for (const item of extractNumbers(text, { skipListPrefixes: false })) {
      spans.push({ raw: item.raw, value: item.primary });
    }
  }

  return spans;
}

export function findNumberDifference(
  oldText: string,
  newText: string,
): { oldRaw: string; newRaw: string } | null {
  const oldSpans = extractFormattedNumberSpans(oldText);
  const newSpans = extractFormattedNumberSpans(newText);
  if (oldSpans.length === 0 || newSpans.length === 0) return null;

  const minLen = Math.min(oldSpans.length, newSpans.length);
  for (let i = 0; i < minLen; i++) {
    const o = oldSpans[i];
    const n = newSpans[i];
    if (o && n && !numbersEqual(o.value, n.value)) {
      return { oldRaw: o.raw, newRaw: n.raw };
    }
  }

  return null;
}
