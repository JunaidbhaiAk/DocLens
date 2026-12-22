"use client";

import { ExternalLink, FileText } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName, formatOrphanTableRows } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

interface SourcePanelProps {
  citation: CitationDto | null;
  titleLabel?: string;
  showInlinePdf?: boolean;
  onClose: () => void;
  onOpenPdf: (citation: CitationDto) => void;
}

const markdownBodyClasses =
  "font-serif text-sm leading-relaxed text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5";

export function SourceDetail({
  citation,
  showInlinePdf = false,
  onOpenPdf,
}: {
  citation: CitationDto;
  showInlinePdf?: boolean;
  onOpenPdf: (citation: CitationDto) => void;
}) {
  const rawTitle = citation.documentTitle ?? "Document";
  const displayTitle = formatDisplayName(rawTitle);
  const supportingText = citation.supportingText ?? null;
  const showContextQuote = Boolean(
    citation.quote && (!supportingText || citation.quote.trim() !== supportingText.trim()),
  );
  const isPdf = Boolean(
    citation.documentId && citation.versionId && citation.mimeType === "application/pdf",
  );

  if (citation.sourceDeleted) {
    return (
      <div className="rounded-[10px] border border-destructive/30 bg-destructive/10 p-4 text-[13px] text-destructive">
        Source deleted. Reference [{citation.marker}] is no longer available.
      </div>
    );
  }

  const pageLabel =
    citation.pageStart !== null
      ? `Page ${citation.pageStart}${
          citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
            ? `–${citation.pageEnd}`
            : ""
        }`
      : null;

  return (
    <div className="space-y-4">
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

      {supportingText ? (
        <div className="space-y-1.5">
          <p className="text-[12.5px] font-semibold text-muted-foreground">Supporting text</p>
          <div
            className={`rounded-[10px] border border-border border-l-[3px] border-l-brand bg-sheet p-4 ${markdownBodyClasses}`}
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
              {formatOrphanTableRows(supportingText)}
            </ReactMarkdown>
          </div>
        </div>
      ) : null}

      {showContextQuote && citation.quote && (!showInlinePdf || !isPdf) ? (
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

      <div>
        {isPdf ? (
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
    </div>
  );
}

function sourceKey(c: CitationDto): string {
  return [c.documentId ?? c.documentTitle, c.versionId, c.pageStart, c.supportingText ?? c.quote].join("|");
}

function sourceLabel(c: CitationDto): string {
  const title = formatDisplayName(c.documentTitle ?? "Document");
  return c.pageStart !== null ? `${title} p.${c.pageStart}` : title;
}

// First few words of the supporting sentence, used only to tell apart chips on the same page.
function snippet(c: CitationDto): string {
  const words = (c.supportingText ?? c.quote ?? "").replace(/[#*_|`>]/g, " ").trim().split(/\s+/);
  return words.length > 4 ? `${words.slice(0, 4).join(" ")}…` : words.join(" ");
}

function uniqueSources(citations: CitationDto[]): CitationDto[] {
  const seen = new Set<string>();
  return citations.filter((c) => {
    const key = sourceKey(c);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function DesktopProofPane({
  allCitations,
  activeCitation,
  onSelectCitation,
  onOpenPdf,
}: {
  allCitations: CitationDto[];
  activeCitation: CitationDto | null;
  onSelectCitation: (citation: CitationDto) => void;
  onOpenPdf: (citation: CitationDto) => void;
}) {
  // Every answer numbers its sources from [1], so markers repeat across a chat. Label pane chips by
  // document and page instead, and merge citations that point at the same passage.
  const sources = uniqueSources(allCitations);
  const activeKey = activeCitation ? sourceKey(activeCitation) : null;
  const labelCounts = new Map<string, number>();
  for (const c of sources) labelCounts.set(sourceLabel(c), (labelCounts.get(sourceLabel(c)) ?? 0) + 1);

  return (
    <aside
      aria-label="Source proof pane"
      className="hidden h-full w-[clamp(440px,40vw,680px)] shrink-0 flex-col border-l border-border bg-sidebar xl:flex"
    >
      <div className="border-b border-border px-4 py-3">
        <p className="text-[12.5px] font-semibold text-muted-foreground">Sources in this chat</p>
        {sources.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {sources.map((cit) => {
              const active = sourceKey(cit) === activeKey;
              return (
                <button
                  key={cit.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectCitation(cit)}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "bg-brand-strong text-white"
                      : "bg-highlight text-foreground hover:shadow-[inset_0_-2px_0_var(--brand)]"
                  }`}
                >
                  <span className="max-w-[260px] truncate">
                    {sourceLabel(cit)}
                    {(labelCounts.get(sourceLabel(cit)) ?? 0) > 1 ? (
                      <span className={active ? "text-white/80" : "text-muted-foreground"}>
                        {` · ${snippet(cit)}`}
                      </span>
                    ) : null}
                  </span>
                  {cit.sourceSuperseded && cit.versionNumber !== null ? (
                    <span className={active ? "text-white/80" : "text-warn"}>v{cit.versionNumber}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {activeCitation ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="p-4">
            <SourceDetail citation={activeCitation} showInlinePdf onOpenPdf={onOpenPdf} />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-highlight text-foreground">
            <FileText className="size-5" />
          </div>
          <p className="text-[13px] text-muted-foreground">
            Click a citation to see where the answer came from.
          </p>
        </div>
      )}
    </aside>
  );
}

export function SourcePanel({
  citation,
  titleLabel,
  showInlinePdf = false,
  onClose,
  onOpenPdf,
}: SourcePanelProps) {
  // The sheet has no Radix trigger, so Radix has nowhere to return focus to on close.
  const openerRef = useRef<HTMLElement | null>(null);

  return (
    <Sheet open={citation !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col p-0 sm:max-w-lg"
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          if (!opener?.isConnected) return;
          event.preventDefault();
          opener.focus();
        }}
      >
        <SheetHeader className="border-b border-border px-6 py-4">
          <SheetTitle className="text-[13px] font-semibold text-muted-foreground">
            {titleLabel ?? `Source [${citation?.marker}]`}
          </SheetTitle>
        </SheetHeader>

        {!citation ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="p-6">
              <SourceDetail
                citation={citation}
                showInlinePdf={showInlinePdf}
                onOpenPdf={onOpenPdf}
              />
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
