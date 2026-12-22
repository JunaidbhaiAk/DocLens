import { cn } from "cn";
import { formatQuote, splitOnDate } from "@/lib/format";

/** A short date never breaks, and keeps its punctuation; a long written-out one may wrap. */
const UNBROKEN_DATE_LENGTH = 24;

/** The document's own sentence, with the date swiped by the highlighter. */
export function HighlightedQuote({ quote, dateText }: { quote: string; dateText: string }) {
  const text = formatQuote(quote);
  const parts = splitOnDate(text, dateText);

  const renderMarked = ([before, date, after]: [string, string, string]) => {
    const punctuation = /^[^\s\p{L}\p{N}]*/u.exec(after)?.[0] ?? "";
    return (
      <>
        {before}
        <span className={cn(date.length <= UNBROKEN_DATE_LENGTH && "whitespace-nowrap")}>
          <mark className="relative isolate inline-block bg-transparent px-0.5 leading-6 text-inherit">
            <span aria-hidden="true" className="date-highlighter animate-highlight-swipe absolute inset-0 -z-10" />
            {date}
          </mark>
          {punctuation}
        </span>
        {after.slice(punctuation.length)}
      </>
    );
  };

  return (
    <blockquote className="max-h-48 overflow-y-auto font-serif text-[14px] leading-7 text-foreground [overflow-wrap:anywhere]">
      &ldquo;{parts ? renderMarked(parts) : text}&rdquo;
    </blockquote>
  );
}
