"use client";

import { cn } from "cn";
import {
  buildMonthGrid,
  formatMonthTitle,
  formatUtc,
  monthStartMs,
  type GridDay,
  type MonthIndex,
} from "@/lib/calendarGrid";
import { countLabel, MARK_COLOR, type CalendarEvents } from "./events";

interface MiniMonthProps {
  month: MonthIndex;
  weekStart: number;
  today: string;
  events: CalendarEvents;
  zooming: boolean;
  onChoose: (month: MonthIndex) => void;
}

function MiniDay({ cell, today, events }: { cell: GridDay } & Pick<MiniMonthProps, "today" | "events">) {
  if (!cell.inMonth) return <span />;
  const item = events.byDate.get(cell.date)?.[0];
  const isToday = cell.date === today;
  return (
    <span
      className={cn(
        "mx-auto flex size-5 items-center justify-center rounded-[4px]",
        item && [
          MARK_COLOR[item.type],
          "font-semibold",
          cell.date < today
            ? "bg-[color-mix(in_srgb,var(--mark)_10%,transparent)] text-foreground/75 shadow-[inset_0_-2px_0_color-mix(in_srgb,var(--mark)_45%,transparent)]"
            : "bg-[color-mix(in_srgb,var(--mark)_24%,transparent)] text-foreground shadow-[inset_0_-2px_0_var(--mark)]",
        ],
        isToday && "rounded-full bg-brand-strong font-semibold text-white",
      )}
    >
      {cell.day}
    </span>
  );
}

export function MiniMonth({ month, weekStart, today, events, zooming, onChoose }: MiniMonthProps) {
  const weeks = buildMonthGrid(month, weekStart);
  const count = weeks
    .flat()
    .reduce((sum, cell) => sum + (cell.inMonth ? (events.byDate.get(cell.date)?.length ?? 0) : 0), 0);

  return (
    <button
      type="button"
      aria-label={`${formatMonthTitle(month)}, ${countLabel(count)}`}
      onClick={() => onChoose(month)}
      style={zooming ? { viewTransitionName: "calendar-month" } : undefined}
      className="flex flex-col gap-2 bg-card p-2.5 text-left outline-none transition-colors duration-[120ms] hover:bg-[color-mix(in_srgb,var(--accent)_35%,var(--card))] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:p-3"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className={cn("text-[13px] font-semibold", count === 0 && "font-medium text-muted-foreground")}>
          {formatUtc(monthStartMs(month), { month: "long" })}
        </span>
        {count > 0 ? (
          <span className="text-xs tabular-nums text-muted-foreground">{countLabel(count)}</span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={cn("grid grid-cols-7 gap-y-0.5 text-center text-[11px] tabular-nums", count === 0 && "text-muted-foreground")}
      >
        {weeks.flat().map((cell) => (
          <MiniDay key={cell.date} cell={cell} today={today} events={events} />
        ))}
      </span>
    </button>
  );
}
