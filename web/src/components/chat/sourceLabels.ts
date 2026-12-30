import { formatDisplayName } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

export function sourceKey(c: CitationDto): string {
  return [c.documentId ?? c.documentTitle, c.versionId, c.pageStart, c.supportingText ?? c.quote].join("|");
}

export function sourceLabel(c: CitationDto): string {
  const title = formatDisplayName(c.documentTitle ?? "Document");
  return c.pageStart !== null ? `${title} p.${c.pageStart}` : title;
}

// First few words of the supporting sentence, used only to tell apart chips on the same page.
export function snippet(c: CitationDto): string {
  const words = (c.supportingText ?? c.quote ?? "").replace(/[#*_|`>]/g, " ").trim().split(/\s+/);
  return words.length > 4 ? `${words.slice(0, 4).join(" ")}…` : words.join(" ");
}

export function uniqueSources(citations: CitationDto[]): CitationDto[] {
  const seen = new Set<string>();
  return citations.filter((c) => {
    const key = sourceKey(c);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
