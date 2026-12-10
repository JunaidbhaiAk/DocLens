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
            "mx-0.5 inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active
              ? "bg-indigo-600 text-white dark:bg-indigo-500"
              : "bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/70 dark:text-indigo-300 dark:hover:bg-indigo-900/60",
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
