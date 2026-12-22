"use client";

import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDisplayName, formatQuote } from "@/lib/format";
import {
  formatDateOnly,
  formatDaysLeft,
  KEY_DATE_TYPE_BADGE_VARIANT,
  KEY_DATE_TYPE_LABELS,
} from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";

interface KeyDateRowProps {
  item: KeyDateDto;
  daysLeft: number | null;
  onSelect: (item: KeyDateDto) => void;
}

export function KeyDateRow({ item, daysLeft, onSelect }: KeyDateRowProps) {
  const isDated = item.date !== null && daysLeft !== null;
  const primaryDate = isDated ? formatDateOnly(item.date!) : item.dateText;
  const secondaryDate = isDated ? formatDaysLeft(daysLeft) : "No exact date";
  const docName = formatDisplayName(item.documentTitle);

  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="group flex w-full flex-col gap-2 px-3.5 py-3 text-left transition-colors duration-[120ms] hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:flex-row sm:items-start sm:gap-4"
      >
        <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 sm:w-32 sm:flex-col sm:items-start">
          <span className="break-words text-[13px] font-semibold tabular-nums text-foreground">
            {primaryDate}
          </span>
          <span
            className={`text-xs tabular-nums ${
              isDated && daysLeft === 0
                ? "font-medium text-brand-strong"
                : "text-muted-foreground"
            }`}
          >
            {secondaryDate}
          </span>
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={KEY_DATE_TYPE_BADGE_VARIANT[item.type]}>
              {KEY_DATE_TYPE_LABELS[item.type]}
            </Badge>
            <span className="min-w-0 break-words text-[14px] font-medium leading-snug text-foreground">
              {item.title}
            </span>
          </div>

          <p className="line-clamp-2 break-words font-serif text-[13px] leading-relaxed text-muted-foreground">
            &ldquo;{formatQuote(item.quote)}&rdquo;
          </p>

          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="break-words">{docName}</span>
            {item.page !== null ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Page {item.page}</span>
              </>
            ) : null}
          </p>
        </div>

        <ChevronRight
          aria-hidden="true"
          className="hidden size-4 shrink-0 self-center text-muted-foreground/60 transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground sm:block"
        />
      </button>
    </li>
  );
}
