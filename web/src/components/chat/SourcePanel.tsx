"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CitationDto } from "@/lib/types";

interface SourcePanelProps {
  citation: CitationDto | null;
  onOpenPdf: (citation: CitationDto) => void;
}

export function SourcePanel({ citation, onOpenPdf }: SourcePanelProps) {
  return (
    <aside className="flex w-full flex-col border-t bg-card p-4 lg:w-80 lg:border-l lg:border-t-0">
      <h2 className="text-sm font-semibold">Source Passage</h2>

      {!citation ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Click any inline citation chip like [1] to inspect the passage and source page.
        </p>
      ) : citation.sourceDeleted ? (
        <div className="mt-3 space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
          <Badge variant="destructive">Source deleted</Badge>
          <p className="text-muted-foreground">
            The source document or version for citation [{citation.marker}] was deleted.
          </p>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-sm">{citation.documentTitle ?? "Document"}</span>
              {citation.versionNumber !== null ? (
                <Badge variant="secondary">v{citation.versionNumber}</Badge>
              ) : null}
              {citation.sourceSuperseded ? (
                <Badge variant="outline">superseded</Badge>
              ) : null}
            </div>
            {citation.sectionPath ? (
              <p className="text-xs text-muted-foreground">Section: {citation.sectionPath}</p>
            ) : null}
            {citation.pageStart !== null ? (
              <p className="text-xs text-muted-foreground">
                Page {citation.pageStart}
                {citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
                  ? `–${citation.pageEnd}`
                  : ""}
              </p>
            ) : null}
          </div>

          {citation.quote ? (
            <blockquote className="rounded-md border bg-muted/30 p-3 text-xs leading-relaxed whitespace-pre-wrap">
              {citation.quote}
            </blockquote>
          ) : null}

          {citation.documentId && citation.versionId && citation.mimeType === "application/pdf" ? (
            <Button type="button" size="sm" className="w-full" onClick={() => onOpenPdf(citation)}>
              Open document
            </Button>
          ) : citation.documentId ? (
            <Button asChild variant="outline" size="sm" className="w-full">
              <Link href={`/documents/${citation.documentId}`}>Open document details</Link>
            </Button>
          ) : null}
        </div>
      )}
    </aside>
  );
}
