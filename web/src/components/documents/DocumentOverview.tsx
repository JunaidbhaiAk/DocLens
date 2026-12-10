"use client";

import { ArrowRight } from "lucide-react";
import type { DocumentOverviewDto } from "@/lib/types";

interface DocumentOverviewProps {
  overview: DocumentOverviewDto | null;
  asking: boolean;
  onAskQuestion: (question: string) => void;
}

export function DocumentOverview({ overview, asking, onAskQuestion }: DocumentOverviewProps) {
  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-card p-5 space-y-4">
        <h2 className="text-[13px] font-medium text-foreground">Summary</h2>
        {!overview ? (
          <p className="text-[13px] text-muted-foreground">No summary available yet.</p>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-foreground/90">{overview.summary}</p>
            <div className="flex flex-wrap gap-1.5">
              {overview.keyTopics.map((topic) => (
                <span
                  key={topic}
                  className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
                >
                  {topic}
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {overview && overview.suggestedQuestions.length > 0 ? (
        <div className="space-y-2">
          <h2 className="text-[13px] font-medium text-foreground">Suggested</h2>
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="divide-y divide-border">
              {overview.suggestedQuestions.slice(0, 3).map((question) => (
                <button
                  key={question}
                  type="button"
                  disabled={asking}
                  onClick={() => onAskQuestion(question)}
                  className="group flex w-full items-center justify-between gap-4 px-3.5 py-2.5 text-left text-[13px] transition-colors duration-[120ms] hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800/60"
                >
                  <span className="text-foreground">{question}</span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground" />
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
