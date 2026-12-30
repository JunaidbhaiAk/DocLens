"use client";

import { FileText } from "lucide-react";
import { SourceDetail } from "@/components/chat/SourceDetail";
import { snippet, sourceKey, sourceLabel } from "@/components/chat/sourceLabels";
import type { CitationDto } from "@/lib/types";
import { cn } from "@/lib/utils";

interface InspectorSourcesTabProps {
  sources: CitationDto[];
  activeCitation: CitationDto | null;
  onSelectCitation: (citation: CitationDto) => void;
  onOpenPdf: (citation: CitationDto) => void;
}

export function InspectorSourcesTab({
  sources,
  activeCitation,
  onSelectCitation,
  onOpenPdf,
}: InspectorSourcesTabProps) {
  return (
    <div className="space-y-4">
      <SourceChips
        sources={sources}
        activeKey={activeCitation ? sourceKey(activeCitation) : null}
        onSelectCitation={onSelectCitation}
      />

      {activeCitation ? (
        <SourceDetail citation={activeCitation} showInlinePdf onOpenPdf={onOpenPdf} />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-border-strong bg-card/60 px-6 py-10 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-highlight text-foreground">
            <FileText className="size-4" />
          </div>
          <p className="text-[13px] text-muted-foreground">
            Click any citation number to inspect the exact passage.
          </p>
        </div>
      )}
    </div>
  );
}

function SourceChips({
  sources,
  activeKey,
  onSelectCitation,
}: {
  sources: CitationDto[];
  activeKey: string | null;
  onSelectCitation: (citation: CitationDto) => void;
}) {
  if (sources.length === 0) return null;
  const labelCounts = new Map<string, number>();
  for (const c of sources) labelCounts.set(sourceLabel(c), (labelCounts.get(sourceLabel(c)) ?? 0) + 1);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {sources.map((cit) => {
        const active = sourceKey(cit) === activeKey;
        return (
          <button
            key={cit.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectCitation(cit)}
            className={cn(
              "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-brand-strong text-white"
                : "bg-highlight text-foreground hover:bg-card hover:shadow-pill",
            )}
          >
            <span className="max-w-[220px] truncate">
              {sourceLabel(cit)}
              {(labelCounts.get(sourceLabel(cit)) ?? 0) > 1 ? (
                <span className={active ? "text-white/80" : "text-muted-foreground"}>
                  {` · ${snippet(cit)}`}
                </span>
              ) : null}
            </span>
            {cit.sourceSuperseded && cit.versionNumber !== null ? (
              <span className={active ? "text-white/80" : "text-warn"}>
                v{cit.versionNumber}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
