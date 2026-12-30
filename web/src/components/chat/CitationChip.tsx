"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto } from "@/lib/types";
import { cn } from "@/lib/utils";

interface CitationChipProps {
  marker: number;
  citation: CitationDto | undefined;
  active: boolean;
  onSelect: (citation: CitationDto) => void;
}

export const citationMarkerClass =
  "relative -top-[0.5em] ml-px rounded-[3px] px-[2px] font-sans text-[0.68em] font-semibold leading-none tabular-nums";

export function CitationChip({ marker, citation, active, onSelect }: CitationChipProps) {
  if (!citation) {
    return <span className="text-xs text-muted-foreground">[{marker}]</span>;
  }

  let tooltipText = "Source deleted";
  if (!citation.sourceDeleted) {
    const pagePart = citation.pageStart !== null ? ` · p.${citation.pageStart}` : "";
    const supersededPart = citation.sourceSuperseded ? " (superseded)" : "";
    tooltipText = `${formatDisplayName(citation.documentTitle ?? "Document")} · v${citation.versionNumber ?? "?"}${pagePart}${supersededPart}`;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Footnote-style superscript number, like a citation in a printed document. */}
        <button
          type="button"
          onClick={() => onSelect(citation)}
          aria-label={`Source ${marker}: ${tooltipText}`}
          className={cn(
            citationMarkerClass,
            "transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active ? "bg-brand-strong text-white" : "text-brand-strong hover:bg-highlight",
          )}
        >
          {marker}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-xs">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  );
}
