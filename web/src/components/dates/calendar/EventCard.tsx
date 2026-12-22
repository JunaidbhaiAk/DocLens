"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDisplayName } from "@/lib/format";
import {
  daysBetween,
  formatDateOnly,
  formatDaysLeft,
  KEY_DATE_TYPE_BADGE_VARIANT,
  KEY_DATE_TYPE_LABELS,
} from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";
import { HighlightedQuote } from "./HighlightedQuote";

interface EventCardProps {
  item: KeyDateDto;
  onBack: (() => void) | null;
  onViewSource: (item: KeyDateDto) => void;
}

export function CardDateLine({ date, today }: { date: string; today: string }) {
  const days = daysBetween(today, date);
  return (
    <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] tabular-nums">
      <span className="font-semibold text-foreground">{formatDateOnly(date, "long")}</span>
      {days !== null ? <span className="text-muted-foreground">{formatDaysLeft(days)}</span> : null}
    </p>
  );
}

export function EventCard({ item, onBack, onViewSource }: EventCardProps) {
  return (
    <div className="space-y-3">
      {onBack ? (
        <Button type="button" variant="ghost" size="xs" autoFocus onClick={onBack} className="-ml-2 h-11 sm:h-6">
          <ChevronLeft aria-hidden="true" />
          Back
        </Button>
      ) : null}
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-base font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
          {item.title}
        </h3>
        <Badge variant={KEY_DATE_TYPE_BADGE_VARIANT[item.type]}>{KEY_DATE_TYPE_LABELS[item.type]}</Badge>
      </div>
      <HighlightedQuote key={item.id} quote={item.quote} dateText={item.dateText} />
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {formatDisplayName(item.documentTitle)}
        {item.page !== null ? <span className="tabular-nums">, page {item.page}</span> : null}
      </p>
      <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-3">
        <Button type="button" size="sm" className="h-11 sm:h-8" onClick={() => onViewSource(item)}>
          View source
        </Button>
        <Button asChild variant="ghost" size="sm" className="h-11 sm:h-8">
          <Link href={`/documents/${item.documentId}`}>Open document</Link>
        </Button>
      </div>
    </div>
  );
}
