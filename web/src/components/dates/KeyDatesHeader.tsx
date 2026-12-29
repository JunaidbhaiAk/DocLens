"use client";

import { CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "./Segmented";
import type { DatesView } from "./useCalendarView";

const VIEWS = [
  { value: "list", text: "List" },
  { value: "calendar", text: "Calendar" },
] as const;

interface KeyDatesHeaderProps {
  showCalendarButton: boolean;
  canExport: boolean;
  view: DatesView;
  onViewChange: (view: DatesView) => void;
  onOpenCalendar: () => void;
}

export function KeyDatesHeader({
  showCalendarButton,
  canExport,
  view,
  onViewChange,
  onOpenCalendar,
}: KeyDatesHeaderProps) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1">
        <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em] text-foreground">
          Dates
        </h1>
        <p className="text-sm text-muted-foreground">
          Renewals, expiries, payments, and deadlines from current document versions.
        </p>
      </div>

      {showCalendarButton ? (
        <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <Segmented label="View" options={VIEWS} value={view} onChange={onViewChange} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canExport}
              aria-describedby={!canExport ? "calendar-export-reason" : undefined}
              onClick={onOpenCalendar}
              className="h-11 shrink-0 sm:h-8"
            >
              <CalendarPlus aria-hidden="true" className="size-4" />
              Add to calendar
            </Button>
          </div>
          {!canExport ? (
            <p id="calendar-export-reason" className="text-xs text-muted-foreground">
              No exact dates from today on to export.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
