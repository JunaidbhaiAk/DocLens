"use client";

import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Info,
  RotateCcw,
  X,
} from "lucide-react";
import Link from "next/link";
import { Children, cloneElement, isValidElement, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationChip } from "@/components/chat/CitationChip";
import { AnswerComparePanel, OutdatedBanner } from "@/components/chat/AnswerCompare";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto, FlaggedNumberItem, MessageDto, VerificationSummary } from "@/lib/types";

interface AssistantMessageProps {
  message: MessageDto;
  earlierMessage?: MessageDto | null;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  inlinePreviewCitation?: CitationDto | null;
  onCloseInlinePreview?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
  onReask?: () => void;
  reasking?: boolean;
  onRetry?: () => void;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dedupeAdjacentCitations(text: string): string {
  return text.replace(/(\[\d+\](?:[ \t]*\[\d+\])+)/g, (cluster) => {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const match of cluster.matchAll(/\[(\d+)\]/g)) {
      const marker = match[1];
      if (marker && !seen.has(marker)) {
        seen.add(marker);
        unique.push(`[${marker}]`);
      }
    }
    return unique.join("");
  });
}

function formatVerificationLabel(v: VerificationSummary): string {
  if (v.unverifiedCount === 0 && v.badCalculations === 0) {
    return v.totalNumbers === 1
      ? "All 1 number found in sources"
      : `All ${v.totalNumbers} numbers found in sources`;
  }

  const parts: string[] = [];
  if (v.unverifiedCount > 0) {
    parts.push(
      v.totalNumbers === 1
        ? "1 of 1 number not found in cited sources"
        : `${v.unverifiedCount} of ${v.totalNumbers} numbers not found in cited sources`,
    );
  }
  if (v.badCalculations > 0) {
    parts.push(
      v.badCalculations === 1
        ? "1 calculation doesn't add up"
        : `${v.badCalculations} calculations don't add up`,
    );
  }
  return parts.join(" · ");
}

function markInlineNumbers(
  text: string,
  unambiguousByRaw: Map<string, FlaggedNumberItem>,
  keyPrefix: string,
): ReactNode {
  if (unambiguousByRaw.size === 0) {
    return text;
  }

  const sortedTokens = Array.from(unambiguousByRaw.keys()).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<!\\d)(${sortedTokens.map(escapeRegExp).join("|")})(?!\\d)`,
    "g",
  );

  const out: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let pieceIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    const item = unambiguousByRaw.get(token);
    if (item) {
      out.push(
        <Tooltip key={`${keyPrefix}-flag-${pieceIdx++}`}>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              className="cursor-help underline decoration-warn decoration-wavy decoration-2 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {token}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-xs">
            {item.reason}
          </TooltipContent>
        </Tooltip>,
      );
    } else {
      out.push(token);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx === 0) return text;
  if (lastIdx < text.length) out.push(text.slice(lastIdx));
  return out;
}

function injectCitationsAndFlags(
  node: ReactNode,
  citationByMarker: Map<number, CitationDto>,
  activeCitationId: string | null,
  onSelectCitation: (citation: CitationDto) => void,
  unambiguousByRaw: Map<string, FlaggedNumberItem>,
): ReactNode {
  return Children.map(node, (child, cIdx) => {
    if (typeof child === "string") {
      const parts = child.split(/(\[\d+\])/g);
      return parts.map((part, idx) => {
        const match = /^\[(\d+)\]$/.exec(part);
        if (!match || !match[1]) {
          return markInlineNumbers(part, unambiguousByRaw, `${cIdx}-${idx}`);
        }
        const marker = Number(match[1]);
        const citation = citationByMarker.get(marker);
        return (
          <CitationChip
            key={`${marker}-${idx}`}
            marker={marker}
            citation={citation}
            active={Boolean(citation && citation.id === activeCitationId)}
            onSelect={onSelectCitation}
          />
        );
      });
    }

    if (isValidElement<{ children?: ReactNode }>(child) && child.props.children !== undefined) {
      return cloneElement(child, {
        ...child.props,
        children: injectCitationsAndFlags(
          child.props.children,
          citationByMarker,
          activeCitationId,
          onSelectCitation,
          unambiguousByRaw,
        ),
      });
    }

    return child;
  });
}

function MobileInlinePreview({
  citation,
  onClose,
  onOpenPdf,
}: {
  citation: CitationDto;
  onClose?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
}) {
  const [quoteCopied, setQuoteCopied] = useState(false);
  const title = formatDisplayName(citation.documentTitle ?? "Document");
  const excerpt = citation.supportingText ?? citation.quote ?? "";
  const exactFound = Boolean(citation.supportingText);

  async function handleCopyQuote() {
    if (!excerpt) return;
    try {
      await navigator.clipboard.writeText(excerpt);
      setQuoteCopied(true);
      window.setTimeout(() => setQuoteCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div className="space-y-2.5 rounded-[12px] border border-border bg-sidebar p-3.5 md:hidden">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileIcon type={mimeToFileType(citation.mimeType)} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold text-foreground">{title}</p>
            <p className="text-xs tabular-nums text-muted-foreground">
              [{citation.marker}]
              {citation.versionNumber !== null ? ` · v${citation.versionNumber}` : ""}
              {citation.pageStart !== null ? ` · Page ${citation.pageStart}` : ""}
            </p>
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label="Close source preview"
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>

      {citation.sourceDeleted ? (
        <div className="rounded-[10px] border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          Source deleted. Reference [{citation.marker}] is no longer available.
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-xs">
            {exactFound ? (
              <span className="inline-flex items-center gap-1 font-medium text-verified">
                <Check className="size-3.5 shrink-0" />
                Exact line found
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Info className="size-3.5 shrink-0" />
                Couldn&apos;t highlight exact line
              </span>
            )}
          </div>

          {excerpt ? (
            <div className="rounded-[8px] border border-border border-l-[3px] border-l-brand bg-sheet p-3 font-serif text-sm leading-relaxed text-foreground">
              <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                {excerpt}
              </ReactMarkdown>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {citation.documentId && citation.versionId && citation.mimeType === "application/pdf" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenPdf?.(citation)}
              >
                <ExternalLink className="size-3.5" />
                Open full page
              </Button>
            ) : citation.documentId ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/documents/${citation.documentId}`}>
                  <ExternalLink className="size-3.5" />
                  Open document
                </Link>
              </Button>
            ) : null}
            {excerpt ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => void handleCopyQuote()}>
                {quoteCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {quoteCopied ? "Copied" : "Copy quote"}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

export function AssistantMessage({
  message,
  earlierMessage = null,
  activeCitationId,
  onSelectCitation,
  inlinePreviewCitation = null,
  onCloseInlinePreview,
  onOpenPdf,
  onReask,
  reasking = false,
  onRetry,
}: AssistantMessageProps) {
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);

  const citationByMarker = useMemo(() => {
    const map = new Map<number, CitationDto>();
    for (const citation of message.citations) {
      map.set(citation.marker, citation);
    }
    return map;
  }, [message.citations]);

  const unambiguousByRaw = useMemo(() => {
    const map = new Map<string, FlaggedNumberItem>();
    for (const item of message.verification?.items ?? []) {
      if (item.unambiguous && !map.has(item.raw)) {
        map.set(item.raw, item);
      }
    }
    return map;
  }, [message.verification]);

  const distinctDocCount = new Set(
    message.citations.map((c) => c.documentId ?? c.documentTitle ?? c.id),
  ).size;

  const wrap = (children: ReactNode) =>
    injectCitationsAndFlags(
      children,
      citationByMarker,
      activeCitationId,
      onSelectCitation,
      unambiguousByRaw,
    );

  const displayContent = useMemo(
    () => dedupeAdjacentCitations(message.content),
    [message.content],
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(displayContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  }

  if (message.status === "REDACTED") {
    return (
      <div className="rounded-[10px] border border-border bg-muted/60 px-4 py-3 text-[13px] italic text-muted-foreground">
        {message.content}
      </div>
    );
  }

  if (message.status === "ERROR") {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-destructive/30 bg-destructive/10 px-4 py-3 text-[13px] text-destructive"
      >
        <span className="flex items-center gap-2">
          <AlertCircle className="size-4 shrink-0" />
          <span>{message.content}</span>
        </span>
        {onRetry ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            <RotateCcw className="size-3.5" />
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (message.status === "NOT_FOUND") {
    return (
      <div className="space-y-1.5 rounded-[10px] border border-border border-l-[3px] border-l-highlight bg-card px-4 py-3">
        <p className="font-serif text-[17px] leading-[1.7] text-foreground">{message.content}</p>
        <p className="text-xs text-muted-foreground">
          Try widening the scope or checking another folder.
        </p>
      </div>
    );
  }

  const verification = message.verification;
  const hasVerification = Boolean(verification && verification.totalNumbers > 0);
  const hasFlags = Boolean(
    verification && (verification.unverifiedCount > 0 || verification.badCalculations > 0),
  );
  const badgeText = verification ? formatVerificationLabel(verification) : "";
  const reaskedVersions = message.citations
    .map((c) => c.versionNumber)
    .filter((v): v is number => v !== null);
  const reaskedVersion =
    reaskedVersions.length > 0
      ? Math.max(...reaskedVersions)
      : (earlierMessage?.outdatedInfo?.newVersionNumber ?? null);
  const earlierVersion = earlierMessage?.outdatedInfo?.oldVersionNumber ?? null;

  return (
    <div className="min-w-0 space-y-2.5">
      {message.outdatedInfo ? (
        <OutdatedBanner info={message.outdatedInfo} busy={reasking} onReask={onReask} />
      ) : null}

      {message.reaskedFromMessageId ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="verified">
            {reaskedVersion ? `Re-asked on version ${reaskedVersion}` : "Re-asked on latest"}
          </Badge>
          {earlierMessage ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setCompareOpen((v) => !v)}
            >
              {compareOpen ? "Hide comparison" : "Compare with earlier answer"}
            </Button>
          ) : null}
        </div>
      ) : null}

      {compareOpen && earlierMessage ? (
        <AnswerComparePanel
          earlier={earlierMessage}
          newer={message}
          olderVersion={earlierVersion}
          newerVersion={reaskedVersion}
        />
      ) : null}

      {message.notice ? (
        <p className="rounded-[10px] border border-border bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
          {message.notice}
        </p>
      ) : null}

      <div className="space-y-3 font-serif text-[17px] leading-[1.7] text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-[13px] [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            img: () => null,
            a: ({ children }) => <span>{wrap(children)}</span>,
            p: ({ children }) => <p>{wrap(children)}</p>,
            li: ({ children }) => <li>{wrap(children)}</li>,
            td: ({ children }) => <td>{wrap(children)}</td>,
            th: ({ children }) => <th>{wrap(children)}</th>,
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
                {wrap(children)}
              </blockquote>
            ),
          }}
        >
          {displayContent}
        </ReactMarkdown>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-sans text-xs tabular-nums text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          {message.citations.length > 0 ? (
            <span>
              {message.citations.length}{" "}
              {message.citations.length === 1 ? "passage" : "passages"} · {distinctDocCount}{" "}
              {distinctDocCount === 1 ? "doc" : "docs"}
            </span>
          ) : null}

          {hasVerification && !hasFlags ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-verified-soft px-2.5 py-0.5 text-xs font-medium text-verified">
              <Check className="size-3 shrink-0" aria-hidden="true" />
              <span>{badgeText}</span>
            </span>
          ) : null}

          {hasVerification && hasFlags ? (
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn transition-colors duration-[120ms] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
              <span>{badgeText}</span>
              <ChevronDown
                className={`size-3 shrink-0 transition-transform duration-[120ms] ${detailsOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      {detailsOpen && verification && verification.items.length > 0 ? (
        <div className="overflow-hidden rounded-[10px] border border-warn/30 bg-warn-soft/50 font-sans">
          <div className="divide-y divide-warn/20">
            {verification.items.map((item, idx) => {
              const firstMarker = item.citationMarkers[0];
              const targetCit =
                firstMarker !== undefined ? citationByMarker.get(firstMarker) : undefined;
              return (
                <div
                  key={`${item.raw}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-warn-soft px-1.5 py-0.5 font-mono font-medium text-warn">
                        {item.raw}
                      </span>
                      <span className="font-medium text-foreground">{item.reason}</span>
                    </div>
                    <p className="truncate text-muted-foreground">{item.excerpt}</p>
                  </div>
                  {targetCit ? (
                    <button
                      type="button"
                      onClick={() => onSelectCitation(targetCit)}
                      className="shrink-0 font-medium text-brand-strong transition-colors duration-[120ms] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Source [{targetCit.marker}]
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {inlinePreviewCitation ? (
        <MobileInlinePreview
          citation={inlinePreviewCitation}
          onClose={onCloseInlinePreview}
          onOpenPdf={onOpenPdf}
        />
      ) : null}
    </div>
  );
}
