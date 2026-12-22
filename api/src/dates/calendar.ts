import { createHash } from "node:crypto";
import type { CalendarEvent, KeyDateTypeName } from "./dates.types.js";

const MAX_LINE_OCTETS = 75;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

const TYPE_LABELS: Record<KeyDateTypeName, string> = {
  RENEWAL: "Renewal",
  EXPIRY: "Expiry",
  PAYMENT_DUE: "Payment due",
  NOTICE_DEADLINE: "Notice deadline",
  OTHER_DEADLINE: "Other deadline",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatUtcStamp(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new Error("Invalid calendar timestamp");
  }
  return [
    String(date.getUTCFullYear()).padStart(4, "0"),
    pad2(date.getUTCMonth() + 1),
    pad2(date.getUTCDate()),
    "T",
    pad2(date.getUTCHours()),
    pad2(date.getUTCMinutes()),
    pad2(date.getUTCSeconds()),
    "Z",
  ].join("");
}

function parseUtcDateOnly(value: string): { year: number; month: number; day: number } {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return { year, month, day };
}

function formatDateValue(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}${pad2(month)}${pad2(day)}`;
}

function nextDateValue(value: string): { start: string; end: string } {
  const { year, month, day } = parseUtcDateOnly(value);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    start: formatDateValue(year, month, day),
    end: formatDateValue(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()),
  };
}

function escapeText(value: string): string {
  // Normalize CRLF/CR first so injected line breaks become escaped \n and can never start a new property.
  // Replace tabs with a space so adjacent words do not merge when control characters are removed.
  return value
    .replace(/\r\n|\r/g, "\n")
    .replace(/\t/g, " ")
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function foldLine(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= MAX_LINE_OCTETS) {
    return line;
  }
  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;

  // Iterate by Unicode code point so multi-byte UTF-8 sequences and surrogate pairs are never split.
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes > 0 && currentBytes + chBytes > MAX_LINE_OCTETS) {
      parts.push(current);
      // RFC 5545 counts the continuation space against the 75-octet line limit.
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }

  if (current.length > 0) {
    parts.push(current);
  }
  return parts.join("\r\n");
}

function buildDescription(event: CalendarEvent): string {
  const parts = [`Type: ${TYPE_LABELS[event.type]}`, `Document: ${event.documentTitle}`];
  if (event.page !== null) {
    parts.push(`Page: ${event.page}`);
  }
  return parts.join("\n");
}

function buildEventLines(event: CalendarEvent, uid: string, dtStamp: string): string[] {
  const { start, end } = nextDateValue(event.date);
  const summary = escapeText(event.title);
  const description = escapeText(buildDescription(event));

  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${summary}`,
    "TRIGGER:-P7D",
    "END:VALARM",
    "END:VEVENT",
  ];
}

/** Builds the .ics text (RFC 5545). `now` is the DTSTAMP. */
export function buildCalendar(events: CalendarEvent[], now: Date): string {
  const dtStamp = formatUtcStamp(now);
  const seenCounts = new Map<string, number>();

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DocLens//Key Dates//EN",
    "CALSCALE:GREGORIAN",
  ];

  for (const event of events) {
    const baseUid = createHash("sha256")
      .update(`${event.documentId}\x00${event.type}\x00${event.date}`, "utf8")
      .digest("hex");
    const count = (seenCounts.get(baseUid) ?? 0) + 1;
    seenCounts.set(baseUid, count);
    const uid = count === 1 ? `${baseUid}@doclens` : `${baseUid}-${count}@doclens`;
    lines.push(...buildEventLines(event, uid, dtStamp));
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
