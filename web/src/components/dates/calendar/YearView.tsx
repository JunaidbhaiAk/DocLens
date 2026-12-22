"use client";

import type { MonthIndex } from "@/lib/calendarGrid";
import type { CalendarEvents } from "./events";
import { MiniMonth } from "./MiniMonth";

interface YearViewProps {
  year: number;
  weekStart: number;
  today: string;
  events: CalendarEvents;
  zoomMonth: MonthIndex | null;
  onChoose: (month: MonthIndex) => void;
}

/** Twelve months on one sheet, split by hairlines (the gap shows the border colour). */
export function YearView({ year, zoomMonth, ...props }: YearViewProps) {
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-border bg-border sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: 12 }, (_, index) => year * 12 + index).map((month) => (
        <MiniMonth key={month} month={month} zooming={month === zoomMonth} {...props} />
      ))}
    </div>
  );
}
