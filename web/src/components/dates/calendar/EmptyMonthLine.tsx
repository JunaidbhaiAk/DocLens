"use client";

import { formatMonthTitle, nextDateAfterMonth, type MonthIndex } from "@/lib/calendarGrid";
import { formatDateOnly } from "@/lib/keyDates";

interface EmptyMonthLineProps {
  month: MonthIndex;
  days: string[];
  onJump: (date: string) => void;
}

export function EmptyMonthLine({ month, days, onJump }: EmptyMonthLineProps) {
  const next = nextDateAfterMonth(days, month);
  return (
    <p className="border-b border-border px-3 py-2 text-[13px] text-muted-foreground">
      Nothing in {formatMonthTitle(month)}.
      {next ? (
        <>
          {" "}
          Next:{" "}
          <button
            type="button"
            onClick={() => onJump(next)}
            className="min-h-11 rounded-sm font-medium tabular-nums text-foreground underline decoration-border decoration-2 underline-offset-4 outline-none hover:decoration-brand focus-visible:ring-2 focus-visible:ring-ring sm:min-h-6"
          >
            {formatDateOnly(next, "long")}
          </button>
          .
        </>
      ) : null}
    </p>
  );
}
