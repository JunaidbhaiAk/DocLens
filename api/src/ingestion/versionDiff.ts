import { extractNumbers, hasMatchingNumber } from "../chat/numberUtils.js";
import {
  type DiffChunkInput,
  type DiffUnit,
  extractDiffUnits,
  findNumberDifference,
  jaccardSimilarity,
} from "./versionDiffExtract.js";

export type ChangeKind = "NUMBERS" | "CHANGED" | "ADDED" | "REMOVED";

export interface DiffCandidate {
  id: string;
  kind: ChangeKind;
  fallbackTitle: string;
  sectionPath: string | null;
  oldQuote: string | null;
  newQuote: string | null;
  oldPage: number | null;
  newPage: number | null;
  numberLabel: string | null;
  numberOld: string | null;
  numberNew: string | null;
  orderIndex: number;
}

export interface VerifiedChangeItem {
  id: string;
  kind: ChangeKind;
  title: string;
  sectionPath: string | null;
  oldQuote: string | null;
  newQuote: string | null;
  oldPage: number | null;
  newPage: number | null;
  numberLabel: string | null;
  numberOld: string | null;
  numberNew: string | null;
}

export interface AiTitleItem {
  id: string;
  title: string;
  numberLabel?: string | null;
}

const MAX_DIFF_ITEMS = 40;
const KIND_ORDER: Record<ChangeKind, number> = {
  NUMBERS: 0,
  CHANGED: 1,
  ADDED: 2,
  REMOVED: 3,
};

function cleanDisplaySnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function deriveLabel(unit: DiffUnit): string {
  if (unit.rowKey) {
    const rawFirst = unit.text
      .split("|")
      .map((s) => s.trim())
      .find(Boolean);
    if (rawFirst) return rawFirst.slice(0, 60);
  }
  if (unit.sectionPath) {
    const lastSegment = unit.sectionPath.split(">").pop()?.trim();
    if (lastSegment) return lastSegment.slice(0, 60);
  }
  const words = cleanDisplaySnippet(unit.text).split(" ").slice(0, 6).join(" ");
  return words.slice(0, 60);
}

function buildFallbackTitle(
  kind: ChangeKind,
  label: string,
  oldNum: string | null,
  newNum: string | null,
): string {
  const cleanLabel = label || "Updated section";
  if (kind === "NUMBERS" && oldNum && newNum) {
    return `${cleanLabel}: ${oldNum} → ${newNum}`.slice(0, 100);
  }
  if (kind === "ADDED") return `Added: ${cleanLabel}`.slice(0, 100);
  if (kind === "REMOVED") return `Removed: ${cleanLabel}`.slice(0, 100);
  return `Updated ${cleanLabel}`.slice(0, 100);
}

export function computeVersionDiff(
  oldChunks: DiffChunkInput[],
  newChunks: DiffChunkInput[],
): { candidates: DiffCandidate[]; totalUnits: number; mostlyChanged: boolean } {
  const oldUnits = extractDiffUnits(oldChunks, "old");
  const newUnits = extractDiffUnits(newChunks, "new");

  const matchedOld = new Set<number>();
  const matchedNew = new Set<number>();

  // Pass 1: exact normalized match (or version-tag-only bump like "(v1)" -> "(v2)")
  const newByNorm = new Map<string, number[]>();
  newUnits.forEach((u, idx) => {
    const bucket = newByNorm.get(u.normText) ?? [];
    bucket.push(idx);
    newByNorm.set(u.normText, bucket);
  });

  oldUnits.forEach((oldU, oIdx) => {
    const bucket = newByNorm.get(oldU.normText);
    const matchIdx = bucket?.find((nIdx) => !matchedNew.has(nIdx));
    if (matchIdx !== undefined) {
      matchedOld.add(oIdx);
      matchedNew.add(matchIdx);
    }
  });

  oldUnits.forEach((oldU, oIdx) => {
    if (matchedOld.has(oIdx)) return;
    const tagMatchIdx = newUnits.findIndex(
      (newU, nIdx) =>
        !matchedNew.has(nIdx) &&
        oldU.stripVersionNorm === newU.stripVersionNorm &&
        oldU.normText !== newU.normText,
    );
    if (tagMatchIdx !== -1) {
      matchedOld.add(oIdx);
      matchedNew.add(tagMatchIdx);
    }
  });

  // Pass 2: greedily pair changed units by similarity
  const pairScores: Array<{ oIdx: number; nIdx: number; score: number }> = [];
  for (let oIdx = 0; oIdx < oldUnits.length; oIdx++) {
    if (matchedOld.has(oIdx)) continue;
    const oldU = oldUnits[oIdx]!;
    for (let nIdx = 0; nIdx < newUnits.length; nIdx++) {
      if (matchedNew.has(nIdx)) continue;
      const newU = newUnits[nIdx]!;
      if (oldU.kind !== newU.kind) continue;

      const baseScore = jaccardSimilarity(oldU.words, newU.words);
      const sameRowKey = Boolean(oldU.rowKey && newU.rowKey && oldU.rowKey === newU.rowKey);
      let score = baseScore;
      if (sameRowKey) {
        score += 0.6;
      }
      if (oldU.sectionPath && newU.sectionPath && oldU.sectionPath === newU.sectionPath) {
        score += 0.15;
      }
      if ((sameRowKey || baseScore >= 0.2) && score >= 0.35) {
        pairScores.push({ oIdx, nIdx, score });
      }
    }
  }

  pairScores.sort((a, b) => b.score - a.score);
  const candidates: DiffCandidate[] = [];

  for (const pair of pairScores) {
    if (matchedOld.has(pair.oIdx) || matchedNew.has(pair.nIdx)) continue;
    matchedOld.add(pair.oIdx);
    matchedNew.add(pair.nIdx);

    const oldU = oldUnits[pair.oIdx]!;
    const newU = newUnits[pair.nIdx]!;
    const numDiff = findNumberDifference(oldU.text, newU.text);
    const kind: ChangeKind = numDiff ? "NUMBERS" : "CHANGED";
    const label = deriveLabel(newU);

    candidates.push({
      id: `chg-${candidates.length + 1}`,
      kind,
      fallbackTitle: buildFallbackTitle(
        kind,
        label,
        numDiff?.oldRaw ?? null,
        numDiff?.newRaw ?? null,
      ),
      sectionPath: newU.sectionPath ?? oldU.sectionPath,
      oldQuote: oldU.text,
      newQuote: newU.text,
      oldPage: oldU.page,
      newPage: newU.page,
      numberLabel: numDiff ? label : null,
      numberOld: numDiff?.oldRaw ?? null,
      numberNew: numDiff?.newRaw ?? null,
      orderIndex: newU.orderIndex,
    });
  }

  newUnits.forEach((newU, nIdx) => {
    if (matchedNew.has(nIdx)) return;
    const label = deriveLabel(newU);
    candidates.push({
      id: `chg-${candidates.length + 1}`,
      kind: "ADDED",
      fallbackTitle: buildFallbackTitle("ADDED", label, null, null),
      sectionPath: newU.sectionPath,
      oldQuote: null,
      newQuote: newU.text,
      oldPage: null,
      newPage: newU.page,
      numberLabel: null,
      numberOld: null,
      numberNew: null,
      orderIndex: newU.orderIndex,
    });
  });

  oldUnits.forEach((oldU, oIdx) => {
    if (matchedOld.has(oIdx)) return;
    const label = deriveLabel(oldU);
    candidates.push({
      id: `chg-${candidates.length + 1}`,
      kind: "REMOVED",
      fallbackTitle: buildFallbackTitle("REMOVED", label, null, null),
      sectionPath: oldU.sectionPath,
      oldQuote: oldU.text,
      newQuote: null,
      oldPage: oldU.page,
      newPage: null,
      numberLabel: null,
      numberOld: null,
      numberNew: null,
      orderIndex: oldU.orderIndex,
    });
  });

  candidates.sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.orderIndex - b.orderIndex,
  );

  const totalUnits = Math.max(oldUnits.length, newUnits.length);
  const mostlyChanged = totalUnits > 0 && candidates.length / totalUnits > 0.5;

  return {
    candidates: candidates.slice(0, MAX_DIFF_ITEMS),
    totalUnits,
    mostlyChanged,
  };
}

function quoteExistsInCorpus(quote: string, corpus: string): boolean {
  const cleanQuote = cleanDisplaySnippet(quote);
  if (!cleanQuote) return false;
  if (corpus.includes(quote)) return true;
  return cleanDisplaySnippet(corpus).includes(cleanQuote);
}

export function verifySingleChange(
  item: VerifiedChangeItem,
  oldCorpus: string,
  newCorpus: string,
): boolean {
  if (!item.title.trim()) return false;

  if (item.kind === "ADDED") {
    if (!item.newQuote || !quoteExistsInCorpus(item.newQuote, newCorpus)) return false;
  } else if (item.kind === "REMOVED") {
    if (!item.oldQuote || !quoteExistsInCorpus(item.oldQuote, oldCorpus)) return false;
  } else {
    if (!item.oldQuote || !quoteExistsInCorpus(item.oldQuote, oldCorpus)) return false;
    if (!item.newQuote || !quoteExistsInCorpus(item.newQuote, newCorpus)) return false;
  }

  if (item.kind === "NUMBERS" && item.numberOld && item.numberNew) {
    const oldPool = extractNumbers(item.oldQuote ?? "", { skipListPrefixes: false }).flatMap(
      (n) => n.candidates,
    );
    const newPool = extractNumbers(item.newQuote ?? "", { skipListPrefixes: false }).flatMap(
      (n) => n.candidates,
    );
    const oldNums = extractNumbers(item.numberOld, { skipListPrefixes: false });
    const newNums = extractNumbers(item.numberNew, { skipListPrefixes: false });
    if (
      oldNums.length === 0 ||
      newNums.length === 0 ||
      !oldNums.every((n) => hasMatchingNumber(oldPool, n)) ||
      !newNums.every((n) => hasMatchingNumber(newPool, n))
    ) {
      return false;
    }
  }

  return true;
}

export function verifyGeneratedChanges(
  candidates: DiffCandidate[],
  aiItems: AiTitleItem[],
  oldCorpus: string,
  newCorpus: string,
): VerifiedChangeItem[] {
  const aiById = new Map<string, AiTitleItem>();
  for (const item of aiItems) {
    aiById.set(item.id, item);
  }

  const verified: VerifiedChangeItem[] = [];
  for (const cand of candidates) {
    const ai = aiById.get(cand.id);
    const title = ai?.title?.trim() ? ai.title.trim().slice(0, 100) : cand.fallbackTitle;
    const numberLabel =
      cand.kind === "NUMBERS"
        ? (ai?.numberLabel?.trim()?.slice(0, 60) || cand.numberLabel)
        : null;

    const item: VerifiedChangeItem = {
      id: cand.id,
      kind: cand.kind,
      title,
      sectionPath: cand.sectionPath,
      oldQuote: cand.oldQuote,
      newQuote: cand.newQuote,
      oldPage: cand.oldPage,
      newPage: cand.newPage,
      numberLabel,
      numberOld: cand.numberOld,
      numberNew: cand.numberNew,
    };

    if (verifySingleChange(item, oldCorpus, newCorpus)) {
      verified.push(item);
    }
  }

  return verified;
}
