"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { DocumentOverviewDto } from "@/lib/types";

interface DocumentOverviewProps {
  overview: DocumentOverviewDto | null;
  writing: boolean;
  retrying: boolean;
  hasLiveVersion: boolean;
  onRetry: () => void;
  asking: boolean;
  onAskQuestion: (question: string) => void;
  onAskOwn: () => void;
  watchOutsSlot?: ReactNode;
  details: Array<{ label: string; value: string }>;
}

/**
 * Overview tab, sized to fit one screen: summary and the watch-outs preview (top items + "See all"
 * side panel) on the left; questions, topics and details on the right.
 */
export function DocumentOverview({
  overview,
  writing,
  retrying,
  hasLiveVersion,
  onRetry,
  asking,
  onAskQuestion,
  onAskOwn,
  watchOutsSlot,
  details,
}: DocumentOverviewProps) {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-6">
        <Summary
          id="in-short"
          overview={overview}
          writing={writing}
          retrying={retrying}
          hasLiveVersion={hasLiveVersion}
          onRetry={onRetry}
        />
        {watchOutsSlot}
      </div>

      <aside className="space-y-6">

        <section
          aria-labelledby="ask-doc"
          className="studio-card rounded-[14px] border border-border bg-card p-4"
        >
          <h2
            id="ask-doc"
            className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
          >
            Ask this document
          </h2>
          {overview && overview.suggestedQuestions.length > 0 ? (
            <ul className="mt-2 divide-y divide-border">
              {overview.suggestedQuestions.slice(0, 5).map((question) => (
                <li key={question}>
                  <button
                    type="button"
                    disabled={asking}
                    onClick={() => onAskQuestion(question)}
                    className="group flex w-full items-start justify-between gap-3 py-2.5 text-left text-[13px] leading-snug text-foreground hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <span>{question}</span>
                    <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-hover:text-brand-strong" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            disabled={asking}
            onClick={onAskOwn}
            className="mt-2 text-[13px] font-medium text-brand-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            Ask your own question
          </button>
        </section>

        {overview && overview.keyTopics.length > 0 ? (
          <section aria-labelledby="topics">
            <h2
              id="topics"
              className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
            >
              Topics
            </h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {overview.keyTopics.map((topic) => (
                <span
                  key={topic}
                  className="rounded-full bg-highlight px-2.5 py-0.5 text-xs text-foreground"
                >
                  {topic}
                </span>
              ))}
            </div>
          </section>
        ) : null}

        <section aria-labelledby="details">
          <h2
            id="details"
            className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
          >
            Details
          </h2>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            {details.map((d) => (
              <div key={d.label} className="contents">
                <dt className="text-muted-foreground">{d.label}</dt>
                <dd className="text-right tabular-nums text-foreground">{d.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </aside>
    </div>
  );
}

function Summary({
  id,
  overview,
  writing,
  retrying,
  hasLiveVersion,
  onRetry,
}: {
  id: string;
  overview: DocumentOverviewDto | null;
  writing: boolean;
  retrying: boolean;
  hasLiveVersion: boolean;
  onRetry: () => void;
}) {
  let content: ReactNode;
  if (overview) {
    content = (
      <p className="mt-3 font-serif text-[15px] leading-[1.7] text-foreground">
        {overview.summary}
      </p>
    );
  } else if (writing) {
    content = (
      <p role="status" className="mt-3 flex min-h-8 items-center text-[13px] text-muted-foreground">
        Writing the summary…
      </p>
    );
  } else if (hasLiveVersion) {
    content = (
      <div className="mt-3 flex min-h-8 flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">The summary could not be written.</p>
        <Button type="button" variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
          <RefreshCw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} />
          Try again
        </Button>
      </div>
    );
  } else {
    content = (
      <p className="mt-3 flex min-h-8 items-center text-[13px] text-muted-foreground">
        No summary available yet.
      </p>
    );
  }

  return (
    <section className="studio-card rounded-[14px] border border-border bg-card p-4">
      <SectionHeading id={id} title="In short" note="Written by DocLens from this document" />
      {content}
    </section>
  );
}

export function SectionHeading({
  id,
  title,
  note,
  aside,
}: {
  id: string;
  title: ReactNode;
  note?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <div>
        <h2 id={id} className="text-[15px] font-semibold text-foreground">
          {title}
        </h2>
        {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      </div>
      {aside}
    </div>
  );
}
