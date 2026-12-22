"use client";

import { useCallback, useState } from "react";
import { monthOfDate, type MonthIndex } from "@/lib/calendarGrid";
import { useZoomTransition } from "./useZoomTransition";

export type CalendarMode = "month" | "year";
export type SlideDirection = "next" | "prev" | undefined;

interface Position {
  month: MonthIndex;
  direction: SlideDirection;
}

function travel(from: Position, to: MonthIndex): Position {
  if (to === from.month) return from;
  return { month: to, direction: to > from.month ? "next" : "prev" };
}

/** Which month is shown, at which distance. The month is set once and never reset by new data. */
export function useCalendarNavigation(startMonth: () => MonthIndex) {
  const [position, setPosition] = useState<Position>(() => ({ month: startMonth(), direction: undefined }));
  const [mode, setMode] = useState<CalendarMode>("month");
  const [picked, setPicked] = useState<string | null>(null);
  const { zoomMonth, zoom } = useZoomTransition();

  const goToMonth = useCallback((month: MonthIndex) => {
    setPosition((current) => travel(current, month));
  }, []);

  const step = useCallback((amount: number) => {
    setPosition((current) => travel(current, current.month + amount));
  }, []);

  const goToDate = useCallback(
    (date: string) => {
      setPicked(date);
      goToMonth(monthOfDate(date));
    },
    [goToMonth],
  );

  const changeMode = useCallback(
    (next: CalendarMode, month: MonthIndex) => {
      if (next === mode) return;
      zoom(month, () => {
        setMode(next);
        setPosition({ month, direction: undefined });
      });
    },
    [mode, zoom],
  );

  return { ...position, mode, picked, zoomMonth, step, goToDate, changeMode };
}
