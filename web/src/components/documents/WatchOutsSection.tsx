"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  DocumentWatchOutsDto,
  WatchOutCategory,
  WatchOutItemDto,
} from "@/lib/types";

const CATEGORY_ORDER: Array<{ key: WatchOutCategory; label: string }> = [
  { key: "NOT_COVERED", label: "Not covered" },
  { key: "COSTS_AND_PENALTIES", label: "Costs and penalties" },
  { key: "DEADLINES", label: "Deadlines" },
  { key: "RENEWALS_AND_LOCK_INS", label: "Renewals and lock-ins" },
  { key: "YOUR_OBLIGATIONS", label: "Your obligations" },
  { key: "LIMITS_AND_CAPS", label: "Limits and caps" },
];

const DEFAULT_VISIBLE_COUNT = 12;

interface WatchOutsSectionProps {
  watchOuts: DocumentWatchOutsDto | null;
  processing: boolean;
  generating: boolean;
  asking: boolean;
  onGenerate: () => void;
  onAskQuestion: (question: string) => void;
  onSelectQuote: (quote: string, page: number | null, sectionPath: string | null) => void;
}

export function formatWatchOutCountLabel(count: number): string {
  return count === 1 ? "1 watch-out" : `${count} watch-outs`;
}

export function WatchOutsSection({
  watchOuts,
  processing,
  generating,
  asking,
  onGenerate,
  onAskQuestion,
  onSelectQuote,
}: WatchOutsSectionProps) {
  const [showAll, setShowAll] = useState(false);

  const items = watchOuts?.items ?? [];
  const visibleItems = showAll ? items : items.slice(0, DEFAULT_VISIBLE_COUNT);
  const grouped = CATEGORY_ORDER.map((cat) => ({
    ...cat,
    entries: visibleItems.filter((item) => item.category === cat.key),
  })).filter((g) => g.entries.length > 0);

  return (
    <section id="watch-outs" className="space-y-3 rounded-[14px] border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-foreground">Watch-outs</h2>
          <p className="text-xs text-muted-foreground">
            Highlights from the document, not legal advice.
          </p>
        </div>
        {watchOuts?.cappedAtPages ? (
          <span className="text-xs text-muted-foreground">
            Checked the first {watchOuts.cappedAtPages} pages.
          </span>
        ) : null}
      </div>

      {processing && !watchOuts ? (
        <p className="text-[13px] text-muted-foreground">Looking for watch-outs…</p>
      ) : !watchOuts ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[13px] text-muted-foreground">
            Scan this document for exclusions, fees, deadlines, renewals, and obligations.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={generating}
            onClick={onGenerate}
          >
            {generating ? "Looking for watch-outs…" : "Find watch-outs"}
          </Button>
        </div>
      ) : watchOuts.status === "UNAVAILABLE" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[13px] text-muted-foreground">Watch-outs unavailable.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={generating}
            onClick={onGenerate}
          >
            <RefreshCw className={`size-3.5 ${generating ? "animate-spin" : ""}`} />
            Try again
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          No watch-outs found: no exclusions, fees, deadlines, renewals, or obligations stood out.
          This isn&apos;t a guarantee; read important documents in full.
        </p>
      ) : (
        <div className="space-y-5 pt-1">
          {grouped.map((group) => (
            <div key={group.key} className="space-y-2.5">
              <h3 className="text-[12px] font-semibold text-muted-foreground">{group.label}</h3>
              <div className="divide-y divide-border rounded-[10px] border border-border">
                {group.entries.map((item) => (
                  <WatchOutRow
                    key={item.id}
                    item={item}
                    versionNumber={watchOuts.versionNumber}
                    asking={asking}
                    onAskQuestion={onAskQuestion}
                    onSelectQuote={onSelectQuote}
                  />
                ))}
              </div>
            </div>
          ))}

          {!showAll && items.length > DEFAULT_VISIBLE_COUNT ? (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowAll(true)}
              >
                Show all {items.length}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function WatchOutRow({
  item,
  versionNumber,
  asking,
  onAskQuestion,
  onSelectQuote,
}: {
  item: WatchOutItemDto;
  versionNumber: number;
  asking: boolean;
  onAskQuestion: (question: string) => void;
  onSelectQuote: (quote: string, page: number | null, sectionPath: string | null) => void;
}) {
  const locationLabel =
    item.page !== null ? `p.${item.page}` : item.sectionPath ? item.sectionPath : null;

  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[13.5px] font-medium text-foreground">{item.title}</p>
          {item.changeStatus === "NEW" ? (
            <span className="rounded-full bg-highlight px-2 py-0.5 text-[11px] font-medium text-brand-strong">
              New in version {versionNumber}
            </span>
          ) : item.changeStatus === "CHANGED" ? (
            <span className="rounded-full bg-highlight px-2 py-0.5 text-[11px] font-medium text-warn">
              Changed in version {versionNumber}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          disabled={asking}
          onClick={() => onAskQuestion(item.question)}
          className="inline-flex items-center gap-1 text-xs font-medium text-brand-strong transition-colors duration-[120ms] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <span>Ask about this</span>
          <ArrowRight className="size-3" />
        </button>
      </div>

      {item.keyFigures.length > 0 || (item.previousFigure && item.changedFigure) ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
          {item.changeStatus === "CHANGED" && item.previousFigure && item.changedFigure ? (
            <span className="font-semibold text-foreground">
              <span className="mr-1.5 font-normal text-muted-foreground line-through">
                {item.previousFigure}
              </span>
              {item.changedFigure}
            </span>
          ) : null}
          {item.keyFigures
            .filter((fig) => fig !== item.changedFigure)
            .map((fig) => (
              <span key={fig} className="font-semibold text-foreground">
                {fig}
              </span>
            ))}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => onSelectQuote(item.quote, item.page, item.sectionPath)}
        className="block w-full rounded-[6px] border border-border/80 border-l-[3px] border-l-brand bg-highlight/45 px-3 py-2 text-left transition-colors duration-[120ms] hover:bg-highlight/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="font-serif text-[13.5px] leading-relaxed text-foreground">
          &ldquo;{item.quote}&rdquo;
        </span>
        {locationLabel ? (
          <span className="ml-2 text-xs tabular-nums text-muted-foreground">({locationLabel})</span>
        ) : null}
      </button>

      {item.limitsQuote ? (
        <button
          type="button"
          onClick={() => onSelectQuote(item.limitsQuote!, item.limitsPage, item.sectionPath)}
          className="block w-full text-left text-xs text-muted-foreground transition-colors duration-[120ms] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="font-semibold text-foreground">Limits:</span>{" "}
          <span className="font-serif">&ldquo;{item.limitsQuote}&rdquo;</span>
          {item.limitsPage !== null ? (
            <span className="ml-1 tabular-nums">(p.{item.limitsPage})</span>
          ) : null}
        </button>
      ) : null}
    </div>
  );
}
