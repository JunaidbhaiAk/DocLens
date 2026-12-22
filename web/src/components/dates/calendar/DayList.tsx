"use client";

import { formatDisplayName } from "@/lib/format";
import { formatDateOnly, KEY_DATE_TYPE_LABELS } from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";
import { EventMark } from "./EventMark";

interface DayListProps {
  items: KeyDateDto[];
  past: boolean;
  onChoose: (item: KeyDateDto, anchor: HTMLElement) => void;
}

/** A day's events as rows: below the phone grid, and inside the "more" card. */
export function DayEvents({ items, past, onChoose, focusId }: DayListProps & { focusId?: string | null }) {
  return (
    <ul className="space-y-1.5">
      {items.map((item) => (
        <li key={item.id}>
          <EventMark
            item={item}
            past={past}
            autoFocus={item.id === focusId}
            onClick={(event) => onChoose(item, event.currentTarget)}
            className="min-h-11 px-2.5 py-1.5"
          >
            <span className="block text-[13px] font-medium leading-snug [overflow-wrap:anywhere]">
              {item.title}
            </span>
            <span className="block text-xs text-foreground/75 [overflow-wrap:anywhere]">
              {KEY_DATE_TYPE_LABELS[item.type]}, {formatDisplayName(item.documentTitle)}
            </span>
          </EventMark>
        </li>
      ))}
    </ul>
  );
}

export function PhoneDayList({ date, ...props }: DayListProps & { date: string }) {
  return (
    <section aria-label={`Dates on ${formatDateOnly(date, "long")}`} className="space-y-2 sm:hidden">
      <h3 className="text-[12.5px] font-semibold tabular-nums text-muted-foreground">
        {formatDateOnly(date, "long")}
      </h3>
      {props.items.length > 0 ? (
        <DayEvents {...props} />
      ) : (
        <p className="text-[13px] text-muted-foreground">No dates on this day.</p>
      )}
    </section>
  );
}
