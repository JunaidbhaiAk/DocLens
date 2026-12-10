"use client";

import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationChip } from "@/components/chat/CitationChip";
import type { CitationDto, MessageDto } from "@/lib/types";

interface AssistantMessageProps {
  message: MessageDto;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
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
}: AssistantMessageProps) {
  const citationByMarker = new Map<number, CitationDto>();
  for (const citation of message.citations) {
    citationByMarker.set(citation.marker, citation);
  }

  const distinctDocCount = new Set(
    message.citations.map((c) => c.documentId ?? c.documentTitle ?? c.id),
  ).size;

  const wrap = (children: ReactNode) =>
    injectCitations(children, citationByMarker, activeCitationId, onSelectCitation);

  if (message.status === "REDACTED") {
    return (
      <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm italic text-muted-foreground">
        {message.content}
      </div>
    );
  }

  if (message.status === "ERROR") {
    return (
      <div
        role="alert"
        className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
      >
        {message.content}
      </div>
    );
  }

  return (
    <div
      className={`space-y-3 rounded-lg border px-4 py-3 text-sm ${
        message.status === "NOT_FOUND" ? "bg-muted/30" : "bg-card"
      }`}
    >
      {message.notice ? (
        <p className="rounded border bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
          {message.notice}
        </p>
      ) : null}

      <div className="space-y-2 leading-relaxed [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-muted/50 [&_th]:px-2 [&_th]:py-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5">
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

      {message.status === "NOT_FOUND" ? (
        <p className="border-t pt-2 text-xs text-muted-foreground">
          Tips: try rephrasing your question, check the selected document scope above, or wait if a
          document is still processing.
        </p>
      ) : null}

      {message.citations.length > 0 ? (
        <p className="border-t pt-2 text-xs text-muted-foreground">
          From {message.citations.length}{" "}
          {message.citations.length === 1 ? "passage" : "passages"} in {distinctDocCount}{" "}
          {distinctDocCount === 1 ? "document" : "documents"}
        </p>
      ) : null}
    </div>
  );
}
