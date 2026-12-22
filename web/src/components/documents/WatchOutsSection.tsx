"use client";

import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { SourceDetail } from "@/components/chat/SourcePanel";
import { SectionHeading } from "@/components/documents/DocumentOverview";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatQuote } from "@/lib/format";
import type {
  CitationDto,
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

const PREVIEW_COUNT = 3;
const DEFAULT_VISIBLE_COUNT = 12;

interface WatchOutsSectionProps {
  watchOuts: DocumentWatchOutsDto | null;
  processing: boolean;
  generating: boolean;
  asking: boolean;
  onGenerate: () => void;
  onAskQuestion: (question: string) => void;
  toCitation: (quote: string, page: number | null, sectionPath: string | null) => CitationDto;
  onOpenPdf: (citation: CitationDto) => void;
}

export function formatWatchOutCountLabel(count: number): string {
  return count === 1 ? "1 watch-out" : `${count} watch-outs`;
}

function categoryLabel(key: WatchOutCategory): string {
  return CATEGORY_ORDER.find((c) => c.key === key)?.label ?? "";
}

// Preview picks what most needs attention: new/changed first, then items with money or time
// figures, then category order.
function topItems(items: WatchOutItemDto[]): WatchOutItemDto[] {
  const rank = (i: WatchOutItemDto) =>
    (i.changeStatus === "NEW" || i.changeStatus === "CHANGED" ? 0 : 100) +
    (i.keyFigures.length > 0 ? 0 : 10) +
    CATEGORY_ORDER.findIndex((c) => c.key === i.category);
  return [...items].sort((a, b) => rank(a) - rank(b)).slice(0, PREVIEW_COUNT);
}

/**
 * Overview card: the top watch-outs at a glance plus a button that opens the full list in a side
 * panel, so the overview fits one screen and nothing important is hidden.
 */
export function WatchOutsSection({
  watchOuts,
  processing,
  generating,
  asking,
  onGenerate,
  onAskQuestion,
  toCitation,
  onOpenPdf,
}: WatchOutsSectionProps) {
  const [open, setOpen] = useState(false);
  const items = watchOuts?.items ?? [];
  const preview = topItems(items);

  return (
    <section
      id="watch-outs"
      aria-labelledby="watch-outs-heading"
      className="doclens-signature scroll-mt-20 rounded-[14px] p-5"
    >
      <SectionHeading
        id="watch-outs-heading"
        title={<WatchOutsTitle count={items.length} />}
        note="Found by DocLens. Highlights from the document, not legal advice."
        aside={
          watchOuts?.cappedAtPages ? (
            <span className="text-xs text-muted-foreground">
              Checked the first {watchOuts.cappedAtPages} pages.
            </span>
          ) : null
        }
      />

      {(processing && !watchOuts) || (generating && (!watchOuts || watchOuts.status === "UNAVAILABLE")) ? (
        <p className="mt-4 text-[13px] text-muted-foreground">Finding watch-outs…</p>
      ) : !watchOuts ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-muted-foreground">
            Scan this document for exclusions, fees, deadlines, renewals, and obligations.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={generating} onClick={onGenerate}>
            Find watch-outs
          </Button>
        </div>
      ) : watchOuts.status === "UNAVAILABLE" ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-muted-foreground">Watch-outs unavailable.</p>
          <Button type="button" variant="outline" size="sm" disabled={generating} onClick={onGenerate}>
            <RefreshCw className={`size-3.5 ${generating ? "animate-spin" : ""}`} />
            Try again
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="mt-4 text-[13px] leading-relaxed text-muted-foreground">
          No watch-outs found: no exclusions, fees, deadlines, renewals, or obligations stood out.
          This isn&apos;t a guarantee; read important documents in full.
        </p>
      ) : (
        <>
          <ul className="mt-4 divide-y divide-border">
            {preview.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => setOpen(true)}
                  className="flex w-full items-baseline gap-3 py-2.5 text-left hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="w-28 shrink-0 text-xs text-muted-foreground">
                    {categoryLabel(item.category)}
                  </span>
                  <span className="min-w-0 flex-1 text-[14px] leading-snug">
                    {withFigures(item.title, item.keyFigures)}
                    <ChangeLabel item={item} versionNumber={watchOuts.versionNumber} />
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen(true)}
            className="mt-3 border-brand/40 text-brand-strong hover:bg-highlight hover:text-brand-strong"
          >
            <DocLensMark />
            {items.length > PREVIEW_COUNT ? `See all ${items.length} watch-outs` : "View details"}
          </Button>

          <WatchOutsSheet
            open={open}
            onOpenChange={setOpen}
            watchOuts={watchOuts}
            asking={asking}
            onAskQuestion={onAskQuestion}
            toCitation={toCitation}
            onOpenPdf={onOpenPdf}
          />
        </>
      )}
    </section>
  );
}

function WatchOutsTitle({ count }: { count: number }) {
  return (
    <>
      <DocLensMark className="mr-2 align-[-1px]" />
      Watch-outs
      {count > 0 ? (
        <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{count}</span>
      ) : null}
    </>
  );
}

function DocLensMark({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-3.5 w-[7px] shrink-0 -skew-x-[14deg] rounded-[2px] bg-brand ${className}`}
    />
  );
}

/** Full list in a right-side panel; a clause opens its PDF page inside the same panel. */
function WatchOutsSheet({
  open,
  onOpenChange,
  watchOuts,
  asking,
  onAskQuestion,
  toCitation,
  onOpenPdf,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  watchOuts: DocumentWatchOutsDto;
  asking: boolean;
  onAskQuestion: (question: string) => void;
  toCitation: WatchOutsSectionProps["toCitation"];
  onOpenPdf: WatchOutsSectionProps["onOpenPdf"];
}) {
  const [filter, setFilter] = useState<WatchOutCategory | "ALL">("ALL");
  const [showAll, setShowAll] = useState(false);
  const [proof, setProof] = useState<CitationDto | null>(null);

  const items = watchOuts.items;
  const counts = CATEGORY_ORDER.map((c) => ({
    ...c,
    count: items.filter((i) => i.category === c.key).length,
  })).filter((c) => c.count > 0);
  const filtered = filter === "ALL" ? items : items.filter((i) => i.category === filter);
  const visible = showAll || filter !== "ALL" ? filtered : filtered.slice(0, DEFAULT_VISIBLE_COUNT);
  const grouped = CATEGORY_ORDER.map((cat) => ({
    ...cat,
    entries: visible.filter((item) => item.category === cat.key),
  })).filter((g) => g.entries.length > 0);

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setProof(null);
      }}
    >
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle className="text-[15px]">
            <WatchOutsTitle count={items.length} />
          </SheetTitle>
          <SheetDescription className="text-xs">
            Found by DocLens. Highlights from the document, not legal advice.
          </SheetDescription>
        </SheetHeader>

        {proof ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <button
              type="button"
              onClick={() => setProof(null)}
              className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-brand-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowLeft className="size-3.5" />
              All watch-outs
            </button>
            <SourceDetail citation={proof} showInlinePdf onOpenPdf={onOpenPdf} />
          </div>
        ) : (
          <>
            {counts.length > 1 ? (
              <div role="group" aria-label="Filter watch-outs" className="flex flex-wrap gap-1.5 border-b border-border px-5 py-3">
                <FilterButton active={filter === "ALL"} onClick={() => setFilter("ALL")}>
                  All <span className="tabular-nums">{items.length}</span>
                </FilterButton>
                {counts.map((c) => (
                  <FilterButton key={c.key} active={filter === c.key} onClick={() => setFilter(c.key)}>
                    {c.label} <span className="tabular-nums">{c.count}</span>
                  </FilterButton>
                ))}
              </div>
            ) : null}

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {grouped.map((group) => (
                <div key={group.key}>
                  <h3 className="text-[12px] font-semibold text-muted-foreground">{group.label}</h3>
                  <ul className="mt-1 divide-y divide-border">
                    {group.entries.map((item) => (
                      <WatchOutRow
                        key={item.id}
                        item={item}
                        versionNumber={watchOuts.versionNumber}
                        asking={asking}
                        onAskQuestion={onAskQuestion}
                        onSelectQuote={(quote, page, section) => setProof(toCitation(quote, page, section))}
                      />
                    ))}
                  </ul>
                </div>
              ))}

              {filter === "ALL" && !showAll && items.length > DEFAULT_VISIBLE_COUNT ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setShowAll(true)}>
                  Show all {items.length}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function FilterButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        active
          ? "border-foreground bg-foreground text-background"
          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function ChangeLabel({ item, versionNumber }: { item: WatchOutItemDto; versionNumber: number }) {
  if (item.changeStatus === "NEW") {
    return (
      <span className="ml-2 align-middle text-[11px] font-medium text-brand-strong">
        New in version {versionNumber}
      </span>
    );
  }
  if (item.changeStatus === "CHANGED") {
    return (
      <span className="ml-2 align-middle text-[11px] font-medium text-warn">
        Changed in version {versionNumber}
      </span>
    );
  }
  return null;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Bold the key figures (amounts, time limits) where they appear in the title.
function withFigures(title: string, figures: string[]): ReactNode {
  const tokens = figures.filter((f) => f && title.includes(f)).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return title;
  const pattern = new RegExp(`(${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  return title.split(pattern).map((part, i) =>
    tokens.includes(part) ? (
      <strong key={i} className="font-semibold">
        {part}
      </strong>
    ) : (
      part
    ),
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
  const location = item.page !== null ? `p.${item.page}` : (item.sectionPath ?? "source");
  // Only when the title is word-for-word the clause is the quote redundant; otherwise always show
  // the exact clause (F4 FR2.2).
  const quoteAddsInfo = normalize(item.quote) !== normalize(item.title);

  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-4">
        <p className="text-[14px] leading-snug text-foreground">
          {withFigures(item.title, item.keyFigures)}
          <ChangeLabel item={item} versionNumber={versionNumber} />
        </p>
        <button
          type="button"
          disabled={asking}
          onClick={() => onAskQuestion(item.question)}
          className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          Ask about this
          <ArrowRight className="size-3" />
        </button>
      </div>

      {item.changeStatus === "CHANGED" && item.previousFigure && item.changedFigure ? (
        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
          <span className="line-through">{item.previousFigure}</span>
          <span className="mx-1">→</span>
          <span className="font-semibold text-foreground">{item.changedFigure}</span>
        </p>
      ) : null}

      <button
        type="button"
        onClick={() => onSelectQuote(item.quote, item.page, item.sectionPath)}
        className="mt-1.5 block max-w-full text-left text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {quoteAddsInfo ? (
          <span className="font-serif italic">&ldquo;{formatQuote(item.quote)}&rdquo; </span>
        ) : null}
        <span className="whitespace-nowrap underline decoration-border underline-offset-2">
          {quoteAddsInfo ? location : `View clause, ${location}`}
        </span>
      </button>

      {item.limitsQuote ? (
        <button
          type="button"
          onClick={() => onSelectQuote(item.limitsQuote!, item.limitsPage, item.sectionPath)}
          className="mt-1 block max-w-full text-left text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="font-semibold text-foreground">Limits:</span>{" "}
          <span className="font-serif italic">&ldquo;{formatQuote(item.limitsQuote)}&rdquo;</span>
          {item.limitsPage !== null ? (
            <span className="ml-1 underline decoration-border underline-offset-2">p.{item.limitsPage}</span>
          ) : null}
        </button>
      ) : null}
    </li>
  );
}
