"use client";

import { AlertCircle, Check, Copy, RotateCcw } from "lucide-react";
import { Children, cloneElement, isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationChip } from "@/components/chat/CitationChip";
import { Button } from "@/components/ui/button";
import type { CitationDto, MessageDto } from "@/lib/types";

interface AssistantMessageProps {
  message: MessageDto;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  onRetry?: () => void;
}

function injectCitations(
  node: ReactNode,
  citationByMarker: Map<number, CitationDto>,
  activeCitationId: string | null,
  onSelectCitation: (citation: CitationDto) => void,
): ReactNode {
  return Children.map(node, (child) => {
    if (typeof child === "string") {
      const parts = child.split(/(\[\d+\])/g);
      return parts.map((part, idx) => {
        const match = /^\[(\d+)\]$/.exec(part);
        if (!match || !match[1]) {
          return part;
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
        children: injectCitations(
          child.props.children,
          citationByMarker,
          activeCitationId,
          onSelectCitation,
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

  const citationByMarker = new Map<number, CitationDto>();
  for (const citation of message.citations) {
    citationByMarker.set(citation.marker, citation);
  }

  const distinctDocCount = new Set(
    message.citations.map((c) => c.documentId ?? c.documentTitle ?? c.id),
  ).size;

  const wrap = (children: ReactNode) =>
    injectCitations(children, citationByMarker, activeCitationId, onSelectCitation);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(message.content);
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
          {message.content}
        </ReactMarkdown>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs tabular-nums text-muted-foreground">
        {message.citations.length > 0 ? (
          <span>
            {message.citations.length}{" "}
            {message.citations.length === 1 ? "passage" : "passages"} · {distinctDocCount}{" "}
            {distinctDocCount === 1 ? "doc" : "docs"}
          </span>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
    </div>
  );
}
