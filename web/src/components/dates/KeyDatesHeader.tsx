"use client";

import { CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

interface KeyDatesHeaderProps {
  showCalendarButton: boolean;
  canExport: boolean;
  onOpenCalendar: () => void;
}

export function KeyDatesHeader({
  showCalendarButton,
  canExport,
  onOpenCalendar,
}: KeyDatesHeaderProps) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-[18px] font-semibold tracking-tight text-foreground">Dates</h1>
        <p className="text-sm text-muted-foreground">
          Renewals, expiries, payments, and deadlines from current document versions.
        </p>
      </div>

      {showCalendarButton ? (
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canExport}
            aria-describedby={!canExport ? "calendar-export-reason" : undefined}
            onClick={onOpenCalendar}
            className="shrink-0"
          >
            <CalendarPlus aria-hidden="true" className="size-4" />
            Add to calendar
          </Button>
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
