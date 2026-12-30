"use client";

import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { toStreamingContent } from "@/components/chat/answerText";
import { CitationChip, citationMarkerClass } from "@/components/chat/CitationChip";
import { injectCitationsAndFlags } from "@/components/chat/citationMarkup";
import { rehypeStreamingCaret } from "@/components/chat/streamingCaret";
import type { CitationDto, FlaggedNumberItem } from "@/lib/types";
import { cn } from "@/lib/utils";

const ANSWER_BODY_CLASSES =
  "space-y-3 font-serif text-[17px] leading-[1.7] text-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-[13px] [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5";

function answerComponents(wrap: (children: ReactNode) => ReactNode): Components {
  return {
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
  };
}

export function AnswerMarkdown({
  content,
  citationByMarker,
  activeCitationId,
  onSelectCitation,
  unambiguousByRaw,
}: {
  content: string;
  citationByMarker: Map<number, CitationDto>;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  unambiguousByRaw: Map<string, FlaggedNumberItem>;
}) {
  const renderChip = (marker: number, key: string) => {
    const citation = citationByMarker.get(marker);
    return (
      <CitationChip
        key={key}
        marker={marker}
        citation={citation}
        active={Boolean(citation && citation.id === activeCitationId)}
        onSelect={onSelectCitation}
      />
    );
  };
  const wrap = (children: ReactNode) =>
    injectCitationsAndFlags(children, renderChip, unambiguousByRaw);

  return (
    <div className={ANSWER_BODY_CLASSES}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={answerComponents(wrap)}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

// Source data only arrives with the finished answer, so markers are not clickable yet.
function renderPendingMarker(marker: number, key: string): ReactNode {
  return (
    <span key={key} className={cn(citationMarkerClass, "text-brand-strong")}>
      {marker}
    </span>
  );
}

const NO_FLAGS = new Map<string, FlaggedNumberItem>();

// Defined once so React keeps the same elements while tokens arrive.
const STREAMING_COMPONENTS = answerComponents((children) =>
  injectCitationsAndFlags(children, renderPendingMarker, NO_FLAGS),
);

export function StreamingMarkdown({ content }: { content: string }) {
  return (
    <div className={ANSWER_BODY_CLASSES}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeStreamingCaret]}
        skipHtml
        components={STREAMING_COMPONENTS}
      >
        {toStreamingContent(content)}
      </ReactMarkdown>
    </div>
  );
}
