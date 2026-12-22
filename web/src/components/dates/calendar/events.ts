import { formatDisplayName } from "@/lib/format";
import { formatDateOnly, KEY_DATE_TYPE_LABELS, parseDateOnlyUtc } from "@/lib/keyDates";
import type { KeyDateDto, KeyDateType } from "@/lib/types";

/** Sets --mark, which every highlighter mark reads. */
export const MARK_COLOR: Record<KeyDateType, string> = {
  RENEWAL: "[--mark:var(--verified)]",
  EXPIRY: "[--mark:var(--warn)]",
  PAYMENT_DUE: "[--mark:var(--chart-4)]",
  NOTICE_DEADLINE: "[--mark:var(--brand)]",
  OTHER_DEADLINE: "[--mark:var(--muted-foreground)]",
};

export interface CalendarEvents {
  byDate: Map<string, KeyDateDto[]>;
  /** Days that have events, ascending. */
  days: string[];
}

export function indexByDate(dates: KeyDateDto[]): CalendarEvents {
  const byDate = new Map<string, KeyDateDto[]>();
  for (const item of dates) {
    if (!item.date || parseDateOnlyUtc(item.date) === null) continue;
    const sameDay = byDate.get(item.date);
    if (sameDay) sameDay.push(item);
    else byDate.set(item.date, [item]);
  }
  return { byDate, days: [...byDate.keys()].sort() };
}

export function eventName(item: KeyDateDto): string {
  const date = item.date ? formatDateOnly(item.date, "long") : item.dateText;
  return `${KEY_DATE_TYPE_LABELS[item.type]}, ${item.title}, ${date}, ${formatDisplayName(item.documentTitle)}`;
}

export function countLabel(count: number): string {
  if (count === 0) return "No dates";
  return count === 1 ? "1 date" : `${count} dates`;
}
