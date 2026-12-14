"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

interface SourcePanelProps {
  citation: CitationDto | null;
  onClose: () => void;
  onOpenPdf: (citation: CitationDto) => void;
}

const markdownBodyClasses =
  "text-sm leading-relaxed text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5";

export function SourcePanel({ citation, onClose, onOpenPdf }: SourcePanelProps) {
  const rawTitle = citation?.documentTitle ?? "Document";
  const displayTitle = formatDisplayName(rawTitle);
  const supportingText = citation?.supportingText ?? null;
  const showContextQuote = Boolean(
    citation?.quote && (!supportingText || citation.quote.trim() !== supportingText.trim()),
  );

  return (
    <Sheet open={citation !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col p-0 sm:max-w-lg">
        <SheetHeader className="border-b border-border px-6 py-4">
          <SheetTitle className="text-[13px] font-medium text-muted-foreground">
            Source [{citation?.marker}]
          </SheetTitle>
        </SheetHeader>

        {!citation ? null : citation.sourceDeleted ? (
          <div className="p-6">
            <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-[13px] text-destructive">
              Source deleted. Reference [{citation.marker}] is no longer available.
            </div>
          </div>
        ) : (
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-5 p-6">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5">
                  <FileIcon type={mimeToFileType(citation.mimeType)} />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <p className="truncate text-sm font-medium text-foreground">{displayTitle}</p>
                    </TooltipTrigger>
                    <TooltipContent>{rawTitle}</TooltipContent>
                  </Tooltip>
                  <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground">
                    {citation.versionNumber !== null ? <span>v{citation.versionNumber}</span> : null}
                    {citation.pageStart !== null ? (
                      <span>
                        Page {citation.pageStart}
                        {citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
                          ? `–${citation.pageEnd}`
                          : ""}
                      </span>
                    ) : null}
                    {citation.sourceSuperseded ? (
                      <span className="text-amber-600 dark:text-amber-400">Superseded</span>
                    ) : null}
                  </div>
                  {citation.sectionPath ? (
                    <p className="text-xs leading-snug text-muted-foreground">
                      {citation.sectionPath}
                    </p>
                  ) : null}
                </div>
              </div>

              {supportingText ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">Supporting text</p>
                  <div
                    className={`rounded-lg border border-amber-400/50 bg-amber-50/70 p-4 dark:border-amber-600/40 dark:bg-amber-950/30 ${markdownBodyClasses}`}
                  >
                    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                      {supportingText}
                    </ReactMarkdown>
                  </div>
                </div>
              ) : null}

              {showContextQuote && citation.quote ? (
                <div className="space-y-1.5">
                  {supportingText ? (
                    <p className="text-xs font-medium text-muted-foreground">Surrounding passage</p>
                  ) : null}
                  <div className={`rounded-lg border border-border bg-muted/30 p-4 ${markdownBodyClasses}`}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                      {citation.quote}
                    </ReactMarkdown>
                  </div>
                </div>
              ) : null}

              <div>
                {citation.documentId &&
                citation.versionId &&
                citation.mimeType === "application/pdf" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => onOpenPdf(citation)}
                  >
                    <ExternalLink className="size-3.5" />
                    Open at page {citation.pageStart ?? 1}
                  </Button>
                ) : citation.documentId ? (
                  <Button asChild variant="outline" size="sm" className="w-full">
                    <Link href={`/documents/${citation.documentId}`}>
                      <ExternalLink className="size-3.5" />
                      Open document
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
