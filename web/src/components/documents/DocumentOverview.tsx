"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DocumentOverviewDto } from "@/lib/types";

interface DocumentOverviewProps {
  overview: DocumentOverviewDto | null;
  asking: boolean;
  onAskQuestion: (question: string) => void;
}

export function DocumentOverview({ overview, asking, onAskQuestion }: DocumentOverviewProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Overview</CardTitle>
        <CardDescription>
          Auto-generated summary, topics, and suggested questions for the current version.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!overview ? (
          <p className="text-sm text-muted-foreground">
            No overview available for this version yet.
          </p>
        ) : (
          <>
            <p className="text-sm leading-relaxed">{overview.summary}</p>
            <div className="flex flex-wrap gap-1.5">
              {overview.keyTopics.map((topic) => (
                <Badge key={topic} variant="secondary">
                  {topic}
                </Badge>
              ))}
            </div>
            <div className="space-y-2 pt-2">
              <p className="text-xs font-medium uppercase text-muted-foreground">
                Suggested questions
              </p>
              <div className="space-y-2">
                {overview.suggestedQuestions.map((question) => (
                  <div
                    key={question}
                    className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
                  >
                    <span>{question}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={asking}
                      onClick={() => onAskQuestion(question)}
                    >
                      Ask
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
