"use client";

import { AlertCircle, AlertTriangle, Check, ChevronDown, Copy, RotateCcw } from "lucide-react";
import { Children, cloneElement, isValidElement, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationChip } from "@/components/chat/CitationChip";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { CitationDto, FlaggedNumberItem, MessageDto, VerificationSummary } from "@/lib/types";

interface AssistantMessageProps {
  message: MessageDto;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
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
              className="cursor-help underline decoration-amber-500 decoration-dotted decoration-2 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

export function AssistantMessage({
  message,
  activeCitationId,
  onSelectCitation,
  onRetry,
}: AssistantMessageProps) {
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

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
      <div className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-[13px] italic text-muted-foreground">
        {message.content}
      </div>
    );
  }

  if (message.status === "ERROR") {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-[13px] text-destructive"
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
      <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm">
        <p className="leading-relaxed text-foreground">{message.content}</p>
      </div>
    );
  }

  const verification = message.verification;
  const hasVerification = Boolean(verification && verification.totalNumbers > 0);
  const hasFlags = Boolean(
    verification && (verification.unverifiedCount > 0 || verification.badCalculations > 0),
  );
  const badgeText = verification ? formatVerificationLabel(verification) : "";

  return (
    <div className="min-w-0 space-y-2.5 text-sm">
      {message.notice ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          {message.notice}
        </p>
      ) : null}

      <div className="space-y-2.5 leading-relaxed text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-[13px] [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/50 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5">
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
              <blockquote className="border-l-2 pl-3 text-muted-foreground">
                {wrap(children)}
              </blockquote>
            ),
          }}
        >
          {displayContent}
        </ReactMarkdown>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs tabular-nums text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2.5">
          {message.citations.length > 0 ? (
            <span>
              {message.citations.length}{" "}
              {message.citations.length === 1 ? "passage" : "passages"} · {distinctDocCount}{" "}
              {distinctDocCount === 1 ? "doc" : "docs"}
            </span>
          ) : null}

          {hasVerification && !hasFlags ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-600/20 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300">
              <Check className="size-3 shrink-0" aria-hidden="true" />
              <span>{badgeText}</span>
            </span>
          ) : null}

          {hasVerification && hasFlags ? (
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-800 transition-colors duration-[120ms] hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-400/40 dark:text-amber-300"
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
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      {detailsOpen && verification && verification.items.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-amber-500/30 bg-amber-500/5">
          <div className="divide-y divide-amber-500/20">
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
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono font-medium text-amber-900 dark:text-amber-200">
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
                      className="shrink-0 font-medium text-indigo-600 transition-colors duration-[120ms] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-indigo-400"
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
    </div>
  );
}
