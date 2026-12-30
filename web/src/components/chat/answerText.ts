import type { CitationDto, VerificationSummary } from "@/lib/types";

export const textLinkClass =
  "inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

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

// Footnote numbers hug the preceding word ("year¹"), so drop the space the model puts before [n].
export function toDisplayContent(content: string): string {
  return dedupeAdjacentCitations(content).replace(/[ \t]+(\[\d+\])/g, "$1");
}

// Closes bold text whose end has not arrived yet, so the asterisks never show.
function closeOpenBold(text: string): string {
  const lastLine = text.slice(text.lastIndexOf("\n") + 1);
  if (lastLine.split("**").length % 2 === 1) return text;
  const trimmed = text.replace(/[*\s]+$/, "");
  return text.endsWith("*") && lastLine.lastIndexOf("**") >= lastLine.trimEnd().length - 2
    ? trimmed
    : `${trimmed}**`;
}

// Mid-stream the text can end inside a marker ("[1"); hold that back until it closes.
export function toStreamingContent(content: string): string {
  return closeOpenBold(toDisplayContent(content).replace(/[ \t]*\[\d*$/, ""));
}

export function formatVerificationLabel(v: VerificationSummary): string {
  if (v.unverifiedCount === 0 && v.badCalculations === 0) {
    return v.totalNumbers === 1
      ? "All 1 number found in sources"
      : `All ${v.totalNumbers} numbers found in sources`;
  }

  const parts: string[] = [];
  if (v.unverifiedCount > 0) {
    parts.push(
      v.totalNumbers === 1
        ? "1 of 1 number not found in cited sources"
        : `${v.unverifiedCount} of ${v.totalNumbers} numbers not found in cited sources`,
    );
  }
  if (v.badCalculations > 0) {
    parts.push(
      v.badCalculations === 1
        ? "1 calculation doesn't add up"
        : `${v.badCalculations} calculations don't add up`,
    );
  }
  return parts.join(" · ");
}

// One footer link per cited page; repeated markers to the same page add nothing for the reader.
export function uniqueByPage(citations: CitationDto[]): CitationDto[] {
  const seen = new Set<string>();
  return citations.filter((c) => {
    if (c.sourceDeleted) return false;
    const key = `${c.documentId ?? c.documentTitle}|${c.versionId}|${c.pageStart}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
