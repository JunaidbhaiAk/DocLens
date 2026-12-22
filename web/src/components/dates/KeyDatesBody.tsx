"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import type { KeyDateDto } from "@/lib/types";
import { CalendarView } from "./calendar/CalendarView";
import { KeyDateGroup } from "./KeyDateGroup";
import { KeyDatesList } from "./KeyDatesList";
import { KeyDateStatusNotices } from "./KeyDateStatusNotices";
import type { DatesView } from "./useCalendarView";
import type { useKeyDates } from "./useKeyDates";

interface KeyDatesBodyProps {
  state: ReturnType<typeof useKeyDates>;
  view: DatesView;
  /** True once the user has used the switch; nothing fades in on page load. */
  animate: boolean;
  onSelectItem: (item: KeyDateDto) => void;
}

export function KeyDatesBody({ state, view, animate, onSelectItem }: KeyDatesBodyProps) {
  const noDatesFound = state.data !== null && state.data.dates.length === 0;
  const allScannedEmpty =
    noDatesFound &&
    state.summary.scanning.length === 0 &&
    state.summary.notScanned.length === 0 &&
    state.summary.failed.length === 0;

  return (
    <div className="space-y-6">
      <KeyDateStatusNotices
        summary={state.summary}
        scanningRequest={state.scanningRequest}
        scanError={state.scanError}
        onScan={() => void state.handleScan()}
      />
      <div key={view} className={`space-y-6 ${animate ? "animate-in fade-in-0 duration-150" : ""}`}>
        {allScannedEmpty ? (
          <EmptyState
            title="No key dates found"
            description="No renewals, expiries, payments, or deadlines were found in your documents."
          />
        ) : noDatesFound && state.summary.scannedCount > 0 ? (
          <p className="rounded-[14px] border border-dashed border-border bg-card/40 px-4 py-8 text-center text-[13px] text-muted-foreground">
            No key dates found in the scanned documents.
          </p>
        ) : null}
        {view === "list" && state.grouped ? (
          <KeyDatesList grouped={state.grouped} onSelectItem={onSelectItem} />
        ) : null}
        {view === "calendar" && state.data && state.grouped && !noDatesFound ? (
          <>
            <CalendarView dates={state.data.dates} today={state.today} onViewSource={onSelectItem} />
            <KeyDateGroup
              id="dates-undated"
              title="No exact date"
              entries={state.grouped.undated.map((item) => ({ item, daysLeft: null }))}
              onSelectItem={onSelectItem}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
