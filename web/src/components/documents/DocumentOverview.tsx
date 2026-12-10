"use client";

import { ArrowRight, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DocumentOverviewDto } from "@/lib/types";

interface DocumentOverviewProps {
  overview: DocumentOverviewDto | null;
  asking: boolean;
  onAskQuestion: (question: string) => void;
}

export function DocumentOverview({ overview, asking, onAskQuestion }: DocumentOverviewProps) {
  return (
    <div className="space-y-6">
      <Card className="rounded-xl">
        <CardHeader>
          <CardTitle className="text-base">Summary</CardTitle>
          <CardDescription>
            Auto-generated overview and topics for the current live version.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!overview ? (
            <p className="text-sm text-muted-foreground">
              No overview available for this version yet.
            </p>
          ) : (
            <>
              <p className="text-sm leading-relaxed text-foreground/90">{overview.summary}</p>
              <div className="flex flex-wrap gap-1.5">
                {overview.keyTopics.map((topic) => (
                  <Badge key={topic} variant="secondary">
                    {topic}
                  </Badge>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {overview && overview.suggestedQuestions.length > 0 ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <Sparkles className="size-3.5 text-primary" />
            <span>Suggested questions</span>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {overview.suggestedQuestions.slice(0, 3).map((question) => (
              <button
                key={question}
                type="button"
                disabled={asking}
                onClick={() => onAskQuestion(question)}
                className="group flex flex-col justify-between rounded-xl border bg-card p-4 text-left transition-all duration-150 hover:border-primary/40 hover:shadow-sm disabled:opacity-50"
              >
                <p className="text-sm font-medium leading-snug">{question}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary">
                  Ask
                  <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
