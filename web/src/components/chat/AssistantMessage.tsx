"use client";

import { AlertCircle, Check, Copy, RotateCcw, Sparkles } from "lucide-react";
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
      <div className="flex gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Sparkles className="size-3.5" />
        </div>
        <div className="rounded-xl border bg-muted/40 px-4 py-3 text-sm italic text-muted-foreground">
          {message.content}
        </div>
      </div>
    );
  }

  if (message.status === "ERROR") {
    return (
      <div className="flex gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
          <AlertCircle className="size-4" />
        </div>
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          <span>{message.content}</span>
          {onRetry ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RotateCcw className="size-3.5" />
              Retry
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (message.status === "NOT_FOUND") {
    return (
      <div className="flex gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <Sparkles className="size-3.5" />
        </div>
        <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm">
          <p className="leading-relaxed">{message.content}</p>
          <p className="text-xs text-muted-foreground">
            Try rephrasing your question, checking the scope pill in the header, or waiting for any
            queued uploads to finish.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3">
      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Sparkles className="size-3.5" />
      </div>

      <div className="min-w-0 flex-1 space-y-2.5 text-sm">
        {message.notice ? (
          <p className="rounded-lg border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
            {message.notice}
          </p>
        ) : null}

        <div className="space-y-2.5 leading-relaxed text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:bg-muted/50 [&_th]:px-2.5 [&_th]:py-1.5 [&_ul]:list-disc [&_ul]:pl-5">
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

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
          {message.citations.length > 0 ? (
            <span>
              From {message.citations.length}{" "}
              {message.citations.length === 1 ? "passage" : "passages"} in {distinctDocCount}{" "}
              {distinctDocCount === 1 ? "document" : "documents"}
            </span>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
