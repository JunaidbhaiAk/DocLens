import { verifyAnswerNumbers, type VerificationSummary } from "./numberCheck.js";
import { extractSupportingText } from "./supportingText.js";

export const NOT_FOUND_MESSAGE = "I couldn't find this in your documents.";

export interface CitationSourceInput {
  markerId: number;
  documentId: string;
  versionId: string;
  chunkId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  content: string;
}

export interface ValidatedCitation {
  marker: number;
  documentId: string;
  versionId: string;
  chunkId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  quote: string;
  supportingText: string | null;
}

export interface ValidatedAnswer {
  content: string;
  status: "COMPLETE" | "NOT_FOUND";
  markers: ValidatedCitation[];
  verification: VerificationSummary | null;
}

function dedupeAdjacentCitations(text: string): string {
  return text.replace(/(\[\d+\](?:[ \t]*\[\d+\])+)/g, (cluster) => {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const match of cluster.matchAll(/\[(\d+)\]/g)) {
      const marker = match[1];
      if (marker && !seen.has(marker)) {
        seen.add(marker);
        unique.push(`[${marker}]`);
      }
    }
    return unique.join("");
  });
}

function cleanStrippedSpacing(text: string): string {
  return dedupeAdjacentCitations(
    text
      .split("\n")
      .map((line) =>
        line
          .replace(/ {2,}/g, " ")
          .replace(/ +([.,;:!?])/g, "$1")
          .trimEnd(),
      )
      .join("\n")
      .trim(),
  );
}

export function validateCitations(
  rawAnswer: string,
  sources: CitationSourceInput[],
): ValidatedAnswer {
  const sourceById = new Map<number, CitationSourceInput>();
  for (const src of sources) {
    sourceById.set(src.markerId, src);
  }

  const usedIds: number[] = [];
  const seenIds = new Set<number>();

  const stripped = rawAnswer.replace(/\[(\d+)\]/g, (full, numStr: string) => {
    const markerId = Number(numStr);
    if (!Number.isInteger(markerId) || !sourceById.has(markerId)) {
      return "";
    }
    if (!seenIds.has(markerId)) {
      seenIds.add(markerId);
      usedIds.push(markerId);
    }
    return full;
  });

  const content = cleanStrippedSpacing(stripped);

  if (content === NOT_FOUND_MESSAGE || usedIds.length === 0) {
    return {
      content: NOT_FOUND_MESSAGE,
      status: "NOT_FOUND",
      markers: [],
      verification: null,
    };
  }

  const markers: ValidatedCitation[] = [];
  const citedSources: CitationSourceInput[] = [];
  for (const id of usedIds) {
    const src = sourceById.get(id);
    if (!src) {
      continue;
    }
    citedSources.push(src);
    markers.push({
      marker: id,
      documentId: src.documentId,
      versionId: src.versionId,
      chunkId: src.chunkId,
      documentTitle: src.documentTitle,
      versionNumber: src.versionNumber,
      pageStart: src.pageStart,
      pageEnd: src.pageEnd,
      sectionPath: src.sectionPath,
      quote: src.content.slice(0, 300),
      supportingText: extractSupportingText(content, id, src.content),
    });
  }

  const verification = verifyAnswerNumbers(content, citedSources);

  return {
    content,
    status: "COMPLETE",
    markers,
    verification,
  };
}
