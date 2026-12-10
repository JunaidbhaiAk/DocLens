"use client";

import type { CitationDto } from "@/lib/types";

interface CitationChipProps {
  marker: number;
  citation: CitationDto | undefined;
  active: boolean;
  onSelect: (citation: CitationDto) => void;
}

export function CitationChip({ marker, citation, active, onSelect }: CitationChipProps) {
  if (!citation) {
    return <span className="text-xs text-muted-foreground">[{marker}]</span>;
  }

  let tooltip = "source deleted";
  if (!citation.sourceDeleted) {
    const pagePart = citation.pageStart !== null ? ` · p.${citation.pageStart}` : "";
    const supersededPart = citation.sourceSuperseded ? " (superseded)" : "";
    tooltip = `${citation.documentTitle ?? "Document"} · v${citation.versionNumber ?? "?"}${pagePart}${supersededPart}`;
  }

  return (
    <button
      type="button"
      title={tooltip}
      onClick={() => onSelect(citation)}
      className={`mx-0.5 inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        active
          ? "bg-primary text-primary-foreground"
          : "bg-secondary text-secondary-foreground hover:bg-primary/20"
      }`}
    >
      [{marker}]
    </button>
  );
}
