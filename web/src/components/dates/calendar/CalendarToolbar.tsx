"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatUtc, monthStartMs, type MonthIndex } from "@/lib/calendarGrid";
import { Segmented } from "../Segmented";
import type { CalendarMode } from "./useCalendarNavigation";

interface CalendarToolbarProps {
  headingId: string;
  month: MonthIndex;
  mode: CalendarMode;
  hasNext: boolean;
  onToday: () => void;
  onNextDate: () => void;
  onStep: (direction: -1 | 1) => void;
  onModeChange: (mode: CalendarMode) => void;
}

const MODES = [
  { value: "month", text: "Month" },
  { value: "year", text: "Year" },
] as const;

export function CalendarToolbar(props: CalendarToolbarProps) {
  const { month, mode } = props;
  const start = monthStartMs(month);
  const year = formatUtc(start, { year: "numeric" });
  const unit = mode === "month" ? "month" : "year";

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <h2 id={props.headingId} aria-live="polite" className="mr-auto text-[22px] leading-8 tracking-tight tabular-nums">
        {mode === "month" ? (
          <>
            <span className="font-semibold text-foreground">{formatUtc(start, { month: "long" })}</span>{" "}
            <span className="font-normal text-muted-foreground">{year}</span>
          </>
        ) : (
          <span className="font-semibold text-foreground">{year}</span>
        )}
      </h2>

      {/* On phones the zoom switch sits beside the month, and these take their own row. */}
      <div className="order-last flex w-full items-center gap-2 sm:order-none sm:w-auto">
        <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-8" onClick={props.onToday}>
          Today
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-11 sm:h-8"
          disabled={!props.hasNext}
          onClick={props.onNextDate}
        >
          Next date
        </Button>
        <div className="ml-auto flex sm:ml-0">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-11 sm:size-8"
            aria-label={`Previous ${unit}`}
            onClick={() => props.onStep(-1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-11 sm:size-8"
            aria-label={`Next ${unit}`}
            onClick={() => props.onStep(1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      <Segmented label="Zoom" options={MODES} value={mode} onChange={props.onModeChange} />
    </div>
  );
}
