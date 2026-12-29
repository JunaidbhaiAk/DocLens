"use client";

import { AlertTriangle, Check, ExternalLink, FileText, GitCompareArrows, X } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef, useState } from "react";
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
import type { CitationDto, DocumentListDto, VerificationSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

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

type InspectorTab = "sources" | "scope" | "checks";

export function DesktopProofPane({
  allCitations,
  activeCitation,
  onSelectCitation,
  onOpenPdf,
  documents = [],
  selectedScopeIds = [],
  scopeFolderId = null,
  onToggleScopeDoc,
  onResetScope,
  scopeBusy = false,
  outdatedCount = 0,
  latestVerification = null,
  onJumpOutdated,
}: {
  allCitations: CitationDto[];
  activeCitation: CitationDto | null;
  onSelectCitation: (citation: CitationDto) => void;
  onOpenPdf: (citation: CitationDto) => void;
  documents?: DocumentListDto[];
  selectedScopeIds?: string[];
  scopeFolderId?: string | null;
  onToggleScopeDoc?: (docId: string) => void;
  onResetScope?: () => void;
  scopeBusy?: boolean;
  outdatedCount?: number;
  latestVerification?: VerificationSummary | null;
  onJumpOutdated?: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("sources");
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);

  // Every answer numbers its sources from [1], so markers repeat across a chat. Label pane chips by
  // document and page instead, and merge citations that point at the same passage.
  const sources = uniqueSources(allCitations);
  const activeKey = activeCitation ? sourceKey(activeCitation) : null;
  const labelCounts = new Map<string, number>();
  for (const c of sources) labelCounts.set(sourceLabel(c), (labelCounts.get(sourceLabel(c)) ?? 0) + 1);

  const readyDocs = documents.filter((d) => d.currentVersion !== null);
  const processingDocs = documents.filter((d) => d.pendingVersion !== null || Boolean(d.preparing));
  const isAllScope = selectedScopeIds.length === 0 && !scopeFolderId;
  const activeScopeCount = isAllScope
    ? readyDocs.length
    : selectedScopeIds.length > 0
      ? selectedScopeIds.length
      : readyDocs.filter((d) => d.folderId === scopeFolderId).length;

  const isDocInScope = (doc: DocumentListDto): boolean => {
    if (isAllScope) return true;
    if (selectedScopeIds.length > 0) return selectedScopeIds.includes(doc.id);
    return doc.folderId === scopeFolderId;
  };

  const tabs: Array<{ id: InspectorTab; label: string; count?: number }> = [
    { id: "sources", label: "Sources", count: sources.length },
    { id: "scope", label: "In scope", count: activeScopeCount },
    { id: "checks", label: "Checks" },
  ];

  return (
    <aside
      aria-label="Chat context inspector"
      className="hidden h-full w-[clamp(360px,33vw,520px)] shrink-0 flex-col border-l border-border bg-surface-subtle xl:flex"
    >
      <div className="border-b border-border px-4 pt-3 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <p className="text-[13.5px] font-semibold text-foreground">Chat context</p>
            <span className="rounded-full bg-highlight px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-foreground">
              {activeScopeCount} on
            </span>
          </div>
          {sources.length > 1 && tab === "sources" ? (
            <span className="text-[11px] text-muted-foreground">
              <kbd className="rounded border border-border-strong bg-card px-1 font-mono text-[10px]">
                [
              </kbd>{" "}
              <kbd className="rounded border border-border-strong bg-card px-1 font-mono text-[10px]">
                ]
              </kbd>
            </span>
          ) : null}
        </div>

        <div
          role="tablist"
          aria-label="Context inspector views"
          className="mt-2.5 grid grid-cols-3 gap-1 rounded-[10px] border border-border bg-muted/60 p-1"
        >
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex h-7 items-center justify-center gap-1.5 rounded-[7px] text-xs transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-card font-semibold text-foreground shadow-pill"
                    : "font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{item.label}</span>
                {item.count !== undefined && item.count > 0 ? (
                  <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div key={tab} className="studio-view min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {tab === "sources" ? (
          <div className="space-y-4">
            {sources.length > 0 ? (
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
            ) : null}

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
        ) : null}

        {tab === "scope" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Switch documents on or off for this chat.
              </p>
              {!isAllScope && onResetScope ? (
                <button
                  type="button"
                  disabled={scopeBusy}
                  onClick={onResetScope}
                  className="shrink-0 text-xs font-medium text-brand-strong hover:underline disabled:opacity-50"
                >
                  Use all
                </button>
              ) : null}
            </div>
            {readyDocs.length === 0 ? (
              <p className="rounded-[12px] border border-border bg-card p-4 text-xs text-muted-foreground">
                No ready documents yet. Upload a file to include it here.
              </p>
            ) : (
              <div className="space-y-2">
                {readyDocs.map((doc) => {
                  const enabled = isDocInScope(doc);
                  const ver = doc.currentVersion;
                  return (
                    <div
                      key={doc.id}
                      className="studio-card flex items-start justify-between gap-3 rounded-[12px] border border-border bg-card px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <Link
                          href={`/documents/${doc.id}`}
                          className="block truncate text-[13px] font-semibold text-foreground hover:text-brand-strong"
                        >
                          {formatDisplayName(doc.title)}
                        </Link>
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                          v{ver?.versionNumber ?? 1}
                          {ver?.pageCount ? ` · ${ver.pageCount} pp` : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`Include ${formatDisplayName(doc.title)} in scope`}
                        disabled={scopeBusy || !onToggleScopeDoc}
                        onClick={() => onToggleScopeDoc?.(doc.id)}
                        className={cn(
                          "relative mt-0.5 h-[20px] w-[36px] shrink-0 rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                          enabled ? "bg-brand-strong" : "bg-border-strong",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "absolute top-[2px] left-[2px] size-4 rounded-full bg-white shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                            enabled && "translate-x-4",
                          )}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {tab === "checks" ? (
          <div className="space-y-3">
            <div className="rounded-[12px] border border-border bg-card p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                Answer verification
              </p>
              <dl className="mt-2.5 divide-y divide-border text-[13px]">
                <div className="flex items-center justify-between py-2">
                  <dt className="text-muted-foreground">Citations checked</dt>
                  <dd className="inline-flex items-center gap-1 font-medium text-verified">
                    <Check className="size-3.5" aria-hidden="true" />
                    Server-side
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <dt className="text-muted-foreground">Latest numbers</dt>
                  <dd
                    className={cn(
                      "font-mono text-xs font-medium tabular-nums",
                      latestVerification &&
                        (latestVerification.unverifiedCount > 0 ||
                          latestVerification.badCalculations > 0)
                        ? "text-warn"
                        : "text-verified",
                    )}
                  >
                    {latestVerification && latestVerification.totalNumbers > 0
                      ? `${latestVerification.totalNumbers - latestVerification.unverifiedCount}/${latestVerification.totalNumbers} matched`
                      : "—"}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <dt className="text-muted-foreground">Outdated replies</dt>
                  <dd
                    className={cn(
                      "font-mono text-xs font-medium tabular-nums",
                      outdatedCount > 0 ? "text-warn" : "text-foreground",
                    )}
                  >
                    {outdatedCount}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <dt className="text-muted-foreground">Unique sources cited</dt>
                  <dd className="font-mono text-xs tabular-nums text-foreground">
                    {sources.length}
                  </dd>
                </div>
              </dl>
            </div>

            {latestVerification &&
            (latestVerification.unverifiedCount > 0 || latestVerification.badCalculations > 0) ? (
              <div className="flex items-start gap-2 rounded-[12px] border border-warn/30 bg-warn-soft/55 p-3 text-xs text-warn">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {latestVerification.unverifiedCount} unverified number(s) and{" "}
                  {latestVerification.badCalculations} calculation mismatch(es) in the latest reply.
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {outdatedCount > 0 && !suggestionDismissed ? (
        <div className="mx-3 mb-3 rounded-[14px] border border-border-strong bg-card p-3.5 shadow-sheet">
          <div className="flex items-start justify-between gap-2">
            <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-foreground">
              <GitCompareArrows className="size-3.5 text-warn" aria-hidden="true" />
              Version update detected
            </p>
            <button
              type="button"
              aria-label="Dismiss version update notice"
              onClick={() => setSuggestionDismissed(true)}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {outdatedCount === 1
              ? "1 answer in this chat cites an older version."
              : `${outdatedCount} answers in this chat cite older versions.`}
          </p>
          {onJumpOutdated ? (
            <Button
              type="button"
              variant="brand"
              size="sm"
              className="mt-2.5 h-7 w-full text-xs"
              onClick={onJumpOutdated}
            >
              Jump to outdated answer
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="border-t border-border px-4 py-2.5 font-mono text-[11px] tabular-nums text-muted-foreground">
        {readyDocs.length} ready
        {processingDocs.length > 0 ? ` · ${processingDocs.length} processing` : ""}
      </div>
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
