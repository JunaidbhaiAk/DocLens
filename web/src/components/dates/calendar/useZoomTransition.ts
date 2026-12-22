"use client";

import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { MonthIndex } from "@/lib/calendarGrid";

/** Grows a small month into the full grid and back, where the browser can; otherwise just swaps. */
export function useZoomTransition() {
  const [zoomMonth, setZoomMonth] = useState<MonthIndex | null>(null);
  const running = useRef<ViewTransition | null>(null);

  const zoom = useCallback((month: MonthIndex, update: () => void) => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof document.startViewTransition !== "function") return update();

    running.current?.skipTransition();
    // The old snapshot needs the name before the transition starts.
    flushSync(() => setZoomMonth(month));
    document.documentElement.dataset.calendarZoom = "";
    const transition = document.startViewTransition(() => flushSync(update));
    running.current = transition;
    // A skipped transition rejects `ready`; the update itself still happens.
    transition.ready.catch(() => undefined);
    void transition.finished.finally(() => {
      if (running.current !== transition) return;
      delete document.documentElement.dataset.calendarZoom;
      running.current = null;
      setZoomMonth(null);
    });
  }, []);

  return { zoomMonth, zoom };
}
