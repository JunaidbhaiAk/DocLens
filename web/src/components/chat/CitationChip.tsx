"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { CitationDto } from "@/lib/types";
import { cn } from "@/lib/utils";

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

  let tooltipText = "Source deleted";
  if (!citation.sourceDeleted) {
    const pagePart = citation.pageStart !== null ? ` · p.${citation.pageStart}` : "";
    const supersededPart = citation.sourceSuperseded ? " (superseded)" : "";
    tooltipText = `${citation.documentTitle ?? "Document"} · v${citation.versionNumber ?? "?"}${pagePart}${supersededPart}`;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onSelect(citation)}
          className={cn(
            "mx-0.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active
              ? "bg-primary text-primary-foreground"
              : "bg-primary/10 text-primary hover:bg-primary/20",
          )}
        >
          [{marker}]
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-xs">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  );
}
