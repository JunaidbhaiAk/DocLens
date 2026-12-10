"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { CitationDto } from "@/lib/types";

interface SourcePanelProps {
  citation: CitationDto | null;
  onClose: () => void;
  onOpenPdf: (citation: CitationDto) => void;
}

export function SourcePanel({ citation, onClose, onOpenPdf }: SourcePanelProps) {
  return (
    <Sheet open={citation !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
        <SheetHeader className="border-b pb-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <span>Source [{citation?.marker}]</span>
          </SheetTitle>
          <SheetDescription>
            Cited passage and document location for this reference.
          </SheetDescription>
        </SheetHeader>

        {!citation ? null : citation.sourceDeleted ? (
          <div className="mt-4 space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
            <Badge variant="destructive">Source deleted</Badge>
            <p className="text-muted-foreground">
              The source document or version for citation [{citation.marker}] was deleted.
            </p>
          </div>
        ) : (
          <ScrollArea className="min-h-0 flex-1 pr-2">
            <div className="space-y-4 py-4">
              <div className="flex items-start gap-3">
                <FileIcon type={mimeToFileType(citation.mimeType)} size="lg" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold leading-snug">
                    {citation.documentTitle ?? "Document"}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {citation.versionNumber !== null ? (
                      <Badge variant="secondary">v{citation.versionNumber}</Badge>
                    ) : null}
                    {citation.pageStart !== null ? (
                      <Badge variant="outline">
                        Page {citation.pageStart}
                        {citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
                          ? `–${citation.pageEnd}`
                          : ""}
                      </Badge>
                    ) : null}
                    {citation.sourceSuperseded ? (
                      <Badge variant="outline">superseded</Badge>
                    ) : null}
                  </div>
                  {citation.sectionPath ? (
                    <p className="text-xs text-muted-foreground">{citation.sectionPath}</p>
                  ) : null}
                </div>
              </div>

              {citation.quote ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Verbatim passage
                  </p>
                  <blockquote className="rounded-xl border bg-muted/40 p-3.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
                    {citation.quote}
                  </blockquote>
                </div>
              ) : null}

              <div className="pt-2">
                {citation.documentId &&
                citation.versionId &&
                citation.mimeType === "application/pdf" ? (
                  <Button type="button" className="w-full" onClick={() => onOpenPdf(citation)}>
                    <ExternalLink className="size-4" />
                    Open at page {citation.pageStart ?? 1}
                  </Button>
                ) : citation.documentId ? (
                  <Button asChild variant="outline" className="w-full">
                    <Link href={`/documents/${citation.documentId}`}>
                      <ExternalLink className="size-4" />
                      Open document details
                    </Link>
                  </Button>
                ) : null}
              </div>
            </div>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  );
}
