/** Pure calendar math on YYYY-MM-DD strings. Everything runs on UTC midnights, so no zone can shift a day. */
import { daysBetween, parseDateOnlyUtc } from "./keyDates";

const MS_PER_DAY = 86_400_000;

/** A month as one number (year * 12 + zero-based month), so stepping is plain addition. */
export type MonthIndex = number;

export interface GridDay {
  date: string;
  day: number;
  inMonth: boolean;
}

function toDateString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function monthStartMs(month: MonthIndex): number {
  return Date.UTC(Math.floor(month / 12), month % 12, 1);
}

export function monthOfDate(date: string): MonthIndex {
  const value = new Date(parseDateOnlyUtc(date) ?? 0);
  return value.getUTCFullYear() * 12 + value.getUTCMonth();
}

function daysInMonth(month: MonthIndex): number {
  return Math.round((monthStartMs(month + 1) - monthStartMs(month)) / MS_PER_DAY);
}

export function dateInMonth(month: MonthIndex, day: number): string {
  return toDateString(monthStartMs(month) + (day - 1) * MS_PER_DAY);
}

export function addDays(date: string, amount: number): string {
  return toDateString((parseDateOnlyUtc(date) ?? 0) + amount * MS_PER_DAY);
}

/** Same day number in another month, clamped to that month's length (31 Jan -> 28 Feb). */
export function addMonthsToDate(date: string, amount: number): string {
  const month = monthOfDate(date) + amount;
  return dateInMonth(month, Math.min(Number(date.slice(8)), daysInMonth(month)));
}

/** 0 = Sunday ... 6 = Saturday. */
function weekday(date: string): number {
  return new Date(parseDateOnlyUtc(date) ?? 0).getUTCDay();
}

/** Weeks covering the month: 4, 5 or 6 rows of 7 days, starting on `weekStart` (0 = Sunday). */
export function buildMonthGrid(month: MonthIndex, weekStart: number): GridDay[][] {
  const first = dateInMonth(month, 1);
  const lead = (weekday(first) - weekStart + 7) % 7;
  const length = daysInMonth(month);
  const weekCount = Math.ceil((lead + length) / 7);

  return Array.from({ length: weekCount }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const offset = week * 7 + column - lead;
      const date = addDays(first, offset);
      return { date, day: Number(date.slice(8)), inMonth: offset >= 0 && offset < length };
    }),
  );
}

/** The day a grid key leads to, or null when the key is not a navigation key. */
export function moveByKey(date: string, key: string, weekStart: number): string | null {
  const column = (weekday(date) - weekStart + 7) % 7;
  switch (key) {
    case "ArrowLeft":
      return addDays(date, -1);
    case "ArrowRight":
      return addDays(date, 1);
    case "ArrowUp":
      return addDays(date, -7);
    case "ArrowDown":
      return addDays(date, 7);
    case "Home":
      return addDays(date, -column);
    case "End":
      return addDays(date, 6 - column);
    case "PageUp":
      return addMonthsToDate(date, -1);
    case "PageDown":
      return addMonthsToDate(date, 1);
    default:
      return null;
  }
}

/** `dates` must be sorted ascending in all helpers below. */
export function nextDateAfterMonth(dates: string[], month: MonthIndex): string | null {
  return dates.find((date) => monthOfDate(date) > month) ?? null;
}

function isUpcoming(date: string, today: string): boolean {
  return (daysBetween(today, date) ?? -1) >= 0;
}

/** Month of the next upcoming date, else the current month. */
export function initialMonth(dates: string[], today: string): MonthIndex {
  return monthOfDate(dates.find((date) => isUpcoming(date, today)) ?? today);
}

/** The day that holds the grid's tab stop (and, on phones, whose events are listed). */
export function activeDay(
  month: MonthIndex,
  picked: string | null,
  dates: string[],
  today: string,
): string {
  if (picked && monthOfDate(picked) === month) return picked;
  const inMonth = dates.filter((date) => monthOfDate(date) === month);
  const eventDay = inMonth.find((date) => isUpcoming(date, today)) ?? inMonth[0];
  if (eventDay) return eventDay;
  return monthOfDate(today) === month ? today : dateInMonth(month, 1);
}

/** First day of the week for a locale, as 0 = Sunday. Falls back to Sunday. */
export function localeWeekStart(locale: string): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const firstDay = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 7;
    return firstDay % 7;
  } catch {
    return 0;
  }
}

export function formatUtc(ms: number, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(new Date(ms));
}

export function formatMonthTitle(month: MonthIndex): string {
  return formatUtc(monthStartMs(month), { month: "long", year: "numeric" });
}
