"use client";

import { useCallback, useEffect, useState } from "react";

export type DatesView = "list" | "calendar";

const STORAGE_KEY = "doclens.dates.view";

/**
 * The stored choice is read after mount, so server and client markup match. The switch and the
 * dates only render once the API has answered, which is later, so the wrong view never flashes.
 */
export function useCalendarView() {
  const [view, setView] = useState<DatesView>("list");
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "calendar") setView("calendar");
    } catch {
      // Storage can be blocked; the list is the default anyway.
    }
  }, []);

  const chooseView = useCallback((next: DatesView) => {
    setView(next);
    setChanged(true);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not remembered, but the switch still works.
    }
  }, []);

  return { view, changed, chooseView };
}
