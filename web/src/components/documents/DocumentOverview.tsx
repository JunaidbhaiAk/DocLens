"use client";

import { ArrowRight } from "lucide-react";
import type { DocumentOverviewDto } from "@/lib/types";

interface DocumentOverviewProps {
  overview: DocumentOverviewDto | null;
  asking: boolean;
  onAskQuestion: (question: string) => void;
  watchOutsSlot?: React.ReactNode;
}

export function DocumentOverview({
  overview,
  asking,
  onAskQuestion,
  watchOutsSlot,
}: DocumentOverviewProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-[14px] border border-border bg-card p-5">
        <h2 className="text-[12.5px] font-semibold text-muted-foreground">Summary</h2>
        {!overview ? (
          <p className="text-[13px] text-muted-foreground">No summary available yet.</p>
        ) : (
          <>
            <p className="font-serif text-base leading-relaxed text-foreground">
              {overview.summary}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {overview.keyTopics.map((topic) => (
                <span
                  key={topic}
                  className="rounded-full bg-highlight px-2.5 py-0.5 text-xs font-medium text-foreground"
                >
                  {topic}
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {watchOutsSlot}

      {overview && overview.suggestedQuestions.length > 0 ? (
        <div className="space-y-2.5">
          <h2 className="text-[12.5px] font-semibold text-muted-foreground">Suggested</h2>
          <div className="space-y-2">
            {overview.suggestedQuestions.slice(0, 3).map((question) => (
              <button
                key={question}
                type="button"
                disabled={asking}
                onClick={() => onAskQuestion(question)}
                className="group flex w-full items-center justify-between gap-4 rounded-[10px] border border-border bg-card px-4 py-3 text-left text-[13px] transition-all duration-[120ms] hover:border-l-[3px] hover:border-l-brand hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <span className="font-medium text-foreground">{question}</span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground" />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
