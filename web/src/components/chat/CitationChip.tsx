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
        <button
          type="button"
          onClick={() => onSelect(citation)}
          className={cn(
            "mx-0.5 inline-flex items-center rounded-[4px] px-1.5 py-0.5 font-sans text-xs font-semibold leading-none transition-all duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
            active
              ? "bg-brand-strong text-white"
              : "bg-highlight text-foreground hover:shadow-[inset_0_-2px_0_var(--brand)]",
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
