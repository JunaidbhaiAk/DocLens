"use client";

import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { buildMonthGrid, formatUtc, moveByKey, type MonthIndex } from "@/lib/calendarGrid";
import { DayCell } from "./DayCell";
import type { CalendarEvents } from "./events";
import type { SlideDirection } from "./useCalendarNavigation";
import type { OpenCard } from "./useEventCard";

export interface MonthGridProps {
  month: MonthIndex;
  direction: SlideDirection;
  weekStart: number;
  today: string;
  activeDate: string;
  events: CalendarEvents;
  labelledBy: string;
  isPhone: boolean;
  onPick: (date: string) => void;
  onOpen: OpenCard;
}

// 1 January 2023 was a Sunday, so day 1 + n is weekday n.
function weekdayName(index: number, width: "short" | "long" | "narrow"): string {
  return formatUtc(Date.UTC(2023, 0, 1 + index), { weekday: width });
}

export function MonthGrid(props: MonthGridProps) {
  const { month, weekStart, events, activeDate, isPhone, onPick, onOpen } = props;
  const tableRef = useRef<HTMLTableElement>(null);
  const focusNext = useRef<string | null>(null);
  const weeks = useMemo(() => buildMonthGrid(month, weekStart), [month, weekStart]);

  // Keyboard moves can change month, so focus waits until the new cells exist.
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    tableRef.current?.querySelector<HTMLElement>(`[data-date="${focusNext.current}"]`)?.focus();
    focusNext.current = null;
  });

  const activate = (cell: HTMLElement, date: string) => {
    if (isPhone) return onPick(date);
    const items = events.byDate.get(date) ?? [];
    const [only] = items;
    if (!only) return;
    if (items.length > 1) return onOpen(date, null, cell);
    onOpen(date, only.id, cell.querySelector<HTMLElement>("[data-event]") ?? cell);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLElement>("[data-date]");
    const date = cell?.dataset.date;
    if (!cell || !date) return;
    if (target === cell && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      return activate(cell, date);
    }
    const next = moveByKey(date, event.key, weekStart);
    if (!next) return;
    event.preventDefault();
    focusNext.current = next;
    onPick(next);
  };

  return (
    <table ref={tableRef} role="grid" aria-labelledby={props.labelledBy} className="w-full table-fixed border-collapse">
      <thead>
        <tr>
          {Array.from({ length: 7 }, (_, column) => (weekStart + column) % 7).map((index) => (
            <th
              key={index}
              scope="col"
              abbr={weekdayName(index, "long")}
              className="py-2 text-center text-xs font-medium text-muted-foreground sm:px-3 sm:text-left"
            >
              {weekdayName(index, isPhone ? "narrow" : "short")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody key={month} data-direction={props.direction} onKeyDown={handleKeyDown} className="calendar-slide">
        {weeks.map((week) => (
          <tr key={week[0]?.date}>
            {week.map((cell) => (
              <DayCell
                key={cell.date}
                cell={cell}
                items={events.byDate.get(cell.date) ?? []}
                today={props.today}
                active={cell.date === activeDate}
                onPick={onPick}
                onOpen={onOpen}
              />
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
