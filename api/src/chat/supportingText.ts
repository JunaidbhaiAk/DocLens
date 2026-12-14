import { splitSentencesWithOffsets } from "./numberCheck.js";
import { extractNumbers, hasMatchingNumber } from "./numberUtils.js";

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "been", "have", "has", "had", "will", "would", "could", "should", "can",
  "may", "might", "per", "not", "only", "all", "any", "into", "your", "our",
  "their", "than", "then", "also", "when", "where", "which", "who", "what",
  "how", "days", "day", "year", "years", "each", "must", "get", "does",
]);

function extractKeywords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/\[\d+\]/g, " ")
    .match(/[a-z]{3,}/g);
  const out = new Set<string>();
  for (const w of words ?? []) {
    if (!STOPWORDS.has(w)) {
      out.add(w);
    }
  }
  return out;
}

interface CandidateUnit {
  formatted: string;
  rawText: string;
  tableGroup?: number;
  header?: string;
  separator?: string;
}

function extractSourceCandidates(content: string): CandidateUnit[] {
  const lines = content.split(/\r?\n/);
  const units: CandidateUnit[] = [];
  let tableIdx = 0;
  let i = 0;

  while (i < lines.length) {
    const line = (lines[i] ?? "").trim();
    const nextLine = (lines[i + 1] ?? "").trim();

    // Detect GFM Markdown table (header | separator | body rows)
    if (line.includes("|") && /^\|?[\s:-]+\|[\s|:-]*$/.test(nextLine)) {
      tableIdx += 1;
      const header = lines[i] as string;
      const separator = lines[i + 1] as string;
      i += 2;
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim().length > 0) {
        const row = (lines[i] as string).trim();
        units.push({
          formatted: `${header.trim()}\n${separator.trim()}\n${row}`,
          rawText: `${header} ${row}`,
          tableGroup: tableIdx,
          header: header.trim(),
          separator: separator.trim(),
        });
        i += 1;
      }
      continue;
    }

    // Group non-table prose block until blank line or table start
    const proseLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? "").trim();
      const lookahead = (lines[i + 1] ?? "").trim();
      if (!cur) {
        i += 1;
        break;
      }
      if (cur.includes("|") && /^\|?[\s:-]+\|[\s|:-]*$/.test(lookahead)) {
        break;
      }
      proseLines.push(cur);
      i += 1;
    }

    if (proseLines.length > 0) {
      const block = proseLines.join(" ");
      for (const s of splitSentencesWithOffsets(block)) {
        const cleaned = s.text.replace(/^#{1,6}\s+/, "").trim();
        if (cleaned.length >= 6) {
          units.push({ formatted: cleaned, rawText: cleaned });
        }
      }
    }
  }

  return units;
}

export function extractSupportingText(
  answerContent: string,
  markerId: number,
  sourceContent: string,
): string | null {
  const answerSentences = splitSentencesWithOffsets(answerContent);
  const markerRegex = new RegExp(`\\[${markerId}\\]`);
  const relevantAnswer = answerSentences.filter((s) => markerRegex.test(s.text));
  const queryText = (relevantAnswer.length > 0 ? relevantAnswer : answerSentences)
    .map((s) => s.text)
    .join(" ");

  const answerNumbers = extractNumbers(queryText);
  const answerKeywords = extractKeywords(queryText);
  if (answerNumbers.length === 0 && answerKeywords.size === 0) {
    return null;
  }

  const units = extractSourceCandidates(sourceContent);
  if (units.length === 0) {
    return null;
  }

  const scored = units.map((unit) => {
    const unitPool = extractNumbers(unit.rawText).flatMap((n) => n.candidates);
    let numMatches = 0;
    for (const num of answerNumbers) {
      if (hasMatchingNumber(unitPool, num)) {
        numMatches += 1;
      }
    }

    const unitWords = extractKeywords(unit.rawText);
    let kwMatches = 0;
    for (const kw of answerKeywords) {
      if (unitWords.has(kw)) {
        kwMatches += 1;
      }
    }

    return {
      unit,
      numMatches,
      kwMatches,
      score: numMatches * 10 + kwMatches * 2,
    };
  });

  scored.sort((a, b) => b.score - a.score || b.numMatches - a.numMatches);
  const top = scored[0];
  if (!top) {
    return null;
  }

  // Confident match threshold (FR6.4): at least 1 shared number OR >= 2 matching content words
  const isConfident = top.numMatches >= 1 || top.kwMatches >= 2;
  if (!isConfident) {
    return null;
  }

  if (top.unit.tableGroup && top.unit.header && top.unit.separator) {
    const matchingRows = scored
      .filter(
        (s) =>
          s.unit.tableGroup === top.unit.tableGroup &&
          (s.numMatches >= 1 || s.kwMatches >= Math.max(2, top.kwMatches)),
      )
      .slice(0, 3)
      .map((s) => s.unit.formatted.split("\n")[2])
      .filter((r): r is string => Boolean(r));

    return `${top.unit.header}\n${top.unit.separator}\n${matchingRows.join("\n")}`;
  }

  return top.unit.formatted.slice(0, 500);
}
