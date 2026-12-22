"use client";

import { Check, Circle, Loader2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDisplayName } from "@/lib/format";
import type { SseStatusPayload } from "@/lib/types";
import { cn } from "@/lib/utils";

type StepState = "done" | "active" | "pending" | "failed";

interface StepRow {
  key: string;
  state: StepState;
  label: string;
  badges?: Array<{ key: string; text: string }>;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// Everything before the newest event is done; the newest is active (or failed for notFound).
// Only the step users wait on next is shown as pending.
function buildRows(steps: SseStatusPayload[]): StepRow[] {
  const rows: StepRow[] = [];
  const latest = steps[steps.length - 1]?.stage;
  const found = steps.find((s) => s.stage === "found");
  const notFound = steps.find((s) => s.stage === "notFound");
  // The newest reading update carries the running count.
  const reading = steps.findLast(
    (s): s is Extract<SseStatusPayload, { stage: "reading" }> => s.stage === "reading",
  );

  const understanding = steps.find((s) => s.stage === "understanding");
  if (understanding) {
    const query = understanding.detail?.query;
    rows.push({
      key: "understanding",
      state: latest === "understanding" ? "active" : "done",
      label: query ? `Understood follow-up as “${query}”` : "Understanding your follow-up…",
    });
  }

  if (found?.stage === "found" && found.detail) {
    const { passages, documents, pages } = found.detail;
    rows.push({
      key: "search",
      state: "done",
      // documents = the ones that matched, not every document searched.
      label: `Found ${plural(passages, "passage")} in ${plural(documents.length, "document")}`,
      badges: pages.map((p) => ({
        key: `${p.documentId}:${p.page ?? "none"}`,
        text: `${formatDisplayName(p.title)}${p.page !== null ? ` p.${p.page}` : ""}`,
      })),
    });
  } else if (notFound?.stage === "notFound") {
    const n = notFound.detail?.documentsSearched;
    rows.push({
      key: "search",
      state: "done",
      label: n === undefined ? "Searched your documents" : `Searched ${plural(n, "document")}`,
    });
    rows.push({
      key: "notFound",
      state: "failed",
      label: "No passage was strong enough, so DocLens isn't guessing",
    });
    return rows;
  } else if (reading) {
    // Find all (F3): counts only, so the row can never show passage text.
    const read = reading.detail?.read ?? 0;
    const total = reading.detail?.total ?? 0;
    const stillReading = latest === "reading";
    const doneLabel = read < total ? `Read ${read} of ${plural(total, "passage")}` : `Read ${plural(total, "passage")}`;
    rows.push({ key: "search", state: "done", label: "Searched your documents" });
    rows.push({
      key: "reading",
      state: stillReading ? "active" : "done",
      label: stillReading
        ? `Reading every passage… ${read} of ${total}`
        : doneLabel,
    });
  } else if (steps.length === 0 || latest === "understanding") {
    // Follow-ups spend a moment rewriting the query before the first event arrives.
    if (steps.length === 0) {
      rows.push({ key: "search", state: "active", label: "Getting started…" });
    }
  } else {
    rows.push({ key: "search", state: "active", label: "Searching your documents…" });
  }

  if (steps.some((s) => s.stage === "writing" || s.stage === "verifying")) {
    rows.push({
      key: "writing",
      state: latest === "writing" ? "active" : "done",
      label: latest === "writing" ? "Writing answer…" : "Wrote answer",
    });
    rows.push({
      key: "verifying",
      state: latest === "verifying" ? "active" : "pending",
      label: "Checking every claim has a source",
    });
  }
  return rows;
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <Check className="size-3.5 text-brand-strong" aria-hidden="true" />;
  if (state === "failed") return <X className="size-3.5 text-warn" aria-hidden="true" />;
  if (state === "active") {
    return <Loader2 className="size-3.5 text-brand motion-safe:animate-spin" aria-hidden="true" />;
  }
  return <Circle className="size-3 text-muted-foreground/60" aria-hidden="true" />;
}

export function ChatSteps({ steps }: { steps: SseStatusPayload[] }) {
  const rows = buildRows(steps);
  return (
    <ol
      aria-live="polite"
      aria-label="Answer progress"
      className="space-y-1.5 font-sans text-xs text-muted-foreground"
    >
      {rows.map((row) => (
        <li
          key={row.key}
          className="flex items-start gap-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-1"
        >
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
            <StepIcon state={row.state} />
          </span>
          <div className="min-w-0 space-y-1">
            <span
              className={cn(
                row.state === "active" && "doclens-shimmer",
                row.state === "pending" && "text-muted-foreground/70",
                row.state === "failed" && "text-foreground",
              )}
            >
              {row.label}
            </span>
            {row.badges && row.badges.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {row.badges.map((b) => (
                  <Badge key={b.key} variant="secondary" className="max-w-full truncate font-normal">
                    {b.text}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
