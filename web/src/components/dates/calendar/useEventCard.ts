"use client";

import { useCallback, useRef, useState } from "react";

/** `itemId` null opens the list of that day's events. */
export type OpenCard = (date: string, itemId: string | null, anchor: HTMLElement) => void;

export interface CardTarget {
  date: string;
  itemId: string | null;
  /** The event last read from the day list, so Back can put focus on it. */
  lastId: string | null;
  fromList: boolean;
}

export function useEventCard() {
  const [target, setTarget] = useState<CardTarget | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  /** Set when the card hands focus to the source panel, so closing must not take it back. */
  const handedOff = useRef(false);

  const open = useCallback<OpenCard>((date, itemId, anchor) => {
    anchorRef.current = anchor;
    handedOff.current = false;
    setTarget({ date, itemId, lastId: null, fromList: itemId === null });
  }, []);

  const choose = useCallback((itemId: string) => {
    setTarget((current) => current && { ...current, itemId });
  }, []);

  const back = useCallback(() => {
    setTarget((current) => current && { ...current, itemId: null, lastId: current.itemId });
  }, []);

  const close = useCallback(() => setTarget(null), []);

  return { target, anchorRef, handedOff, open, choose, back, close };
}
