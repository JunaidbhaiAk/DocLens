"use client";

import { cn } from "cn";
import type { GridDay } from "@/lib/calendarGrid";
import { formatDateOnly } from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";
import { countLabel, MARK_COLOR } from "./events";
import { EventMark } from "./EventMark";
import type { OpenCard } from "./useEventCard";

interface DayCellProps {
  cell: GridDay;
  items: KeyDateDto[];
  today: string;
  active: boolean;
  onPick: (date: string) => void;
  onOpen: OpenCard;
}

const VISIBLE_EVENTS = 2;

/** Titles get as many lines as the day has room for. */
function titleLines(count: number): string {
  if (count === 1) return "line-clamp-3";
  return count === 2 ? "line-clamp-2" : "block truncate";
}

interface DayNumberProps {
  day: number;
  isToday: boolean;
  muted: boolean;
  selected?: boolean;
}

function DayNumber({ day, isToday, muted, selected }: DayNumberProps) {
  return (
    <span
      className={cn(
        "flex size-6 items-center justify-center rounded-full text-[12.5px] tabular-nums",
        muted && "text-muted-foreground",
        // The selected fill on phones is too dark for muted text.
        selected && "max-sm:text-foreground",
        isToday && "bg-brand-strong font-semibold text-white",
      )}
    >
      {day}
    </span>
  );
}

export function DayCell({ cell, items, today, active, onPick, onOpen }: DayCellProps) {
  const frame = "border-t border-l border-border p-1 align-top first:border-l-0 sm:h-28 sm:p-1.5";
  if (!cell.inMonth) {
    return (
      <td className={cn(frame, "bg-muted/40 dark:bg-background/60")}>
        <div className="flex justify-center sm:justify-start">
          <DayNumber day={cell.day} isToday={cell.date === today} muted />
        </div>
      </td>
    );
  }

  const past = cell.date < today;
  const hidden = items.length - VISIBLE_EVENTS;

  return (
    <td
      data-date={cell.date}
      tabIndex={active ? 0 : -1}
      aria-selected={active}
      aria-current={cell.date === today ? "date" : undefined}
      aria-label={`${formatDateOnly(cell.date, "long")}, ${countLabel(items.length)}`}
      onClick={() => onPick(cell.date)}
      className={cn(
        frame,
        "h-12 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:cursor-pointer",
        active && "max-sm:bg-accent",
      )}
    >
      <div className="flex flex-col items-center gap-1 sm:items-stretch">
        <DayNumber day={cell.day} isToday={cell.date === today} muted={past} selected={active} />

        <span aria-hidden="true" className="flex h-1.5 gap-0.5 sm:hidden">
          {items.slice(0, 3).map((item) => (
            <span
              key={item.id}
              className={cn("size-1.5 rounded-[2px] bg-(--mark)", MARK_COLOR[item.type], past && "opacity-45")}
            />
          ))}
        </span>

        <div className="hidden space-y-1 sm:block">
          {items.slice(0, VISIBLE_EVENTS).map((item) => (
            <EventMark
              key={item.id}
              item={item}
              past={past}
              tabIndex={-1}
              onClick={(event) => onOpen(cell.date, item.id, event.currentTarget)}
            >
              <span className={cn("text-xs leading-4 [overflow-wrap:anywhere]", titleLines(items.length))}>
                {item.title}
              </span>
            </EventMark>
          ))}
          {hidden > 0 ? (
            <button
              type="button"
              tabIndex={-1}
              aria-haspopup="dialog"
              onClick={(event) => onOpen(cell.date, null, event.currentTarget)}
              className="h-6 rounded-[4px] px-1.5 text-xs font-medium tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {hidden} more
            </button>
          ) : null}
        </div>
      </div>
    </td>
  );
}
