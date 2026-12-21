"use client";

import { AlertTriangle, ListChecks } from "lucide-react";
import type { CoverageDto } from "@/lib/types";

const INCOMPLETE_SENTENCE = "The list may be incomplete.";

// The receipt text is built on the server from counts, so it also shows after a reload.
export function CoverageReceipt({ coverage }: { coverage: CoverageDto }) {
  const [before, after] = coverage.receipt.split(INCOMPLETE_SENTENCE);
  const hasWarning = coverage.receipt.includes(INCOMPLETE_SENTENCE);
  return (
    <p className="flex items-start gap-1.5 font-sans text-xs text-muted-foreground">
      <ListChecks className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>
        {before}
        {hasWarning ? (
          <span className="inline-flex items-center gap-1 font-medium text-warn">
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            {INCOMPLETE_SENTENCE}
          </span>
        ) : null}
        {after}
      </span>
    </p>
  );
}

// Shown under a normal answer to a list-like question. It never starts Find all by itself.
export function ListHint({ onFindAll, disabled }: { onFindAll: () => void; disabled: boolean }) {
  return (
    <p className="font-sans text-xs text-muted-foreground">
      This list may be incomplete.{" "}
      <button
        type="button"
        disabled={disabled}
        onClick={onFindAll}
        className="font-medium text-brand-strong underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        Search every passage
      </button>
    </p>
  );
}
