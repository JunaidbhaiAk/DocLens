"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { activeDay, initialMonth, localeWeekStart, monthOfDate, nextDateAfterMonth } from "@/lib/calendarGrid";
import type { KeyDateDto } from "@/lib/types";
import { CalendarToolbar } from "./CalendarToolbar";
import { PhoneDayList } from "./DayList";
import { EmptyMonthLine } from "./EmptyMonthLine";
import { EventCardHost } from "./EventCardHost";
import { indexByDate } from "./events";
import { MonthGrid } from "./MonthGrid";
import { useCalendarNavigation } from "./useCalendarNavigation";
import { useEventCard } from "./useEventCard";
import { useIsPhone } from "./useIsPhone";
import { YearView } from "./YearView";

interface CalendarViewProps {
  dates: KeyDateDto[];
  today: string;
  onViewSource: (item: KeyDateDto) => void;
}

export function CalendarView({ dates, today, onViewSource }: CalendarViewProps) {
  const events = useMemo(() => indexByDate(dates), [dates]);
  const nav = useCalendarNavigation(() => initialMonth(events.days, today));
  const card = useEventCard();
  const isPhone = useIsPhone();
  const headingId = useId();
  // Only mounts in the browser, after the dates have loaded.
  const [weekStart] = useState(() => localeWeekStart(navigator.language));

  const { month, mode } = nav;
  const year = Math.floor(month / 12);
  // The chosen small month disappears as it grows, so keyboard focus moves to the grid.
  const focusGrid = useRef(false);
  useEffect(() => {
    if (mode !== "month" || !focusGrid.current) return;
    focusGrid.current = false;
    document.querySelector<HTMLElement>('[data-calendar] [tabindex="0"]')?.focus({ preventScroll: true });
  }, [mode]);
  const shownUntil = mode === "month" ? month : year * 12 + 11;
  const next = nextDateAfterMonth(events.days, shownUntil);
  const active = activeDay(month, nav.picked, events.days, today);
  const monthIsEmpty = !events.days.some((day) => monthOfDate(day) === month);

  return (
    <div data-calendar className="space-y-3">
      <CalendarToolbar
        headingId={headingId}
        month={month}
        mode={mode}
        hasNext={next !== null}
        onToday={() => nav.goToDate(today)}
        onNextDate={() => next && nav.goToDate(next)}
        onStep={(direction) => nav.step(mode === "month" ? direction : direction * 12)}
        onModeChange={(value) => nav.changeMode(value, month)}
      />

      {mode === "year" ? (
        <YearView
          year={year}
          weekStart={weekStart}
          today={today}
          events={events}
          zoomMonth={nav.zoomMonth}
          onChoose={(chosen) => {
            focusGrid.current = true;
            nav.changeMode("month", chosen);
          }}
        />
      ) : (
        <>
          <div
            className="overflow-hidden rounded-[14px] border border-border bg-card"
            style={nav.zoomMonth === month ? { viewTransitionName: "calendar-month" } : undefined}
          >
            {monthIsEmpty ? <EmptyMonthLine month={month} days={events.days} onJump={nav.goToDate} /> : null}
            <MonthGrid
              month={month}
              direction={nav.direction}
              weekStart={weekStart}
              today={today}
              activeDate={active}
              events={events}
              labelledBy={headingId}
              isPhone={isPhone}
              onPick={nav.goToDate}
              onOpen={card.open}
            />
          </div>
          <PhoneDayList
            date={active}
            items={events.byDate.get(active) ?? []}
            past={active < today}
            onChoose={(item, anchor) => card.open(active, item.id, anchor)}
          />
        </>
      )}

      <EventCardHost
        card={card}
        events={events}
        today={today}
        isPhone={isPhone}
        onViewSource={onViewSource}
      />
    </div>
  );
}
