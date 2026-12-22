import type { CalendarEvent } from "./dates.types.js";

/** Builds the .ics text (RFC 5545). `now` is the DTSTAMP. */
export function buildCalendar(_events: CalendarEvent[], _now: Date): string {
  throw new Error("Not implemented yet");
}
