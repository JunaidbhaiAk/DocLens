"use client";

import { ExternalLink } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName, formatOrphanTableRows } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

const markdownBodyClasses =
  "font-serif text-sm leading-relaxed text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5";

function isPdfCitation(citation: CitationDto): boolean {
  return Boolean(
    citation.documentId && citation.versionId && citation.mimeType === "application/pdf",
  );
}

export function SourceDetail({
  citation,
  showInlinePdf = false,
  onOpenPdf,
}: {
  citation: CitationDto;
  showInlinePdf?: boolean;
  onOpenPdf: (citation: CitationDto) => void;
}) {
  const isPdf = isPdfCitation(citation);

  if (citation.sourceDeleted) {
    return (
      <div className="rounded-[10px] border border-destructive/30 bg-destructive/10 p-4 text-[13px] text-destructive">
        Source deleted. Reference [{citation.marker}] is no longer available.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SourceHeading citation={citation} />

      {showInlinePdf && isPdf && citation.documentId && citation.versionId ? (
        <PdfViewer
          documentId={citation.documentId}
          versionId={citation.versionId}
          initialPage={citation.pageStart ?? 1}
          pageEnd={citation.pageEnd}
          highlightText={citation.supportingText}
          compact
        />
      ) : null}

      <SourcePassages citation={citation} showSurrounding={!showInlinePdf || !isPdf} />

      <SourceActions citation={citation} showInlinePdf={showInlinePdf} onOpenPdf={onOpenPdf} />
    </div>
  );
}

function formatPageLabel(citation: CitationDto): string | null {
  if (citation.pageStart === null) return null;
  const range =
    citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
      ? `–${citation.pageEnd}`
      : "";
  return `Page ${citation.pageStart}${range}`;
}

function SourceHeading({ citation }: { citation: CitationDto }) {
  const rawTitle = citation.documentTitle ?? "Document";
  const displayTitle = formatDisplayName(rawTitle);
  const pageLabel = formatPageLabel(citation);

  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5">
        <FileIcon type={mimeToFileType(citation.mimeType)} tile />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <p className="truncate text-sm font-semibold text-foreground">{displayTitle}</p>
          </TooltipTrigger>
          <TooltipContent>{rawTitle}</TooltipContent>
        </Tooltip>
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground">
          {pageLabel ? <span>{pageLabel}</span> : null}
          {pageLabel && citation.versionNumber !== null ? <span>·</span> : null}
          {citation.versionNumber !== null ? <span>version {citation.versionNumber}</span> : null}
          {citation.sourceSuperseded ? (
            <span className="font-medium text-warn">Superseded</span>
          ) : null}
        </div>
        {citation.sectionPath ? (
          <p className="text-xs leading-snug text-muted-foreground">{citation.sectionPath}</p>
        ) : null}
      </div>
    </div>
  );
}

function SourcePassages({
  citation,
  showSurrounding,
}: {
  citation: CitationDto;
  showSurrounding: boolean;
}) {
  const supportingText = citation.supportingText ?? null;
  const showContextQuote = Boolean(
    citation.quote && (!supportingText || citation.quote.trim() !== supportingText.trim()),
  );

  return (
    <>
      {supportingText ? (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            Supporting text
          </p>
          <div
            className={`rounded-[12px] border border-brand/30 bg-sheet p-4 shadow-sheet ${markdownBodyClasses}`}
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
              {formatOrphanTableRows(supportingText)}
            </ReactMarkdown>
          </div>
        </div>
      ) : null}

      {showContextQuote && citation.quote && showSurrounding ? (
        <div className="space-y-1.5">
          {supportingText ? (
            <p className="text-[12.5px] font-semibold text-muted-foreground">Surrounding passage</p>
          ) : null}
          <div className={`rounded-[10px] border border-border bg-card p-4 ${markdownBodyClasses}`}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
              {formatOrphanTableRows(citation.quote)}
            </ReactMarkdown>
          </div>
        </div>
      ) : null}
    </>
  );
}

function SourceActions({
  citation,
  showInlinePdf,
  onOpenPdf,
}: {
  citation: CitationDto;
  showInlinePdf: boolean;
  onOpenPdf: (citation: CitationDto) => void;
}) {
  return (
    <div>
      {isPdfCitation(citation) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() => onOpenPdf(citation)}
        >
          <ExternalLink className="size-3.5" />
          {showInlinePdf ? "Open full document" : `Open at page ${citation.pageStart ?? 1}`}
        </Button>
      ) : citation.documentId ? (
        <Button asChild variant="outline" size="sm" className="w-full">
          <Link href={`/documents/${citation.documentId}`}>
            <ExternalLink className="size-3.5" />
            Open full document
          </Link>
        </Button>
      ) : null}
    </div>
  );
}
