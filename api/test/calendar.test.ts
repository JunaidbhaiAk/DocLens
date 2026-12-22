import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCalendar } from "../src/dates/calendar.js";
import type { CalendarEvent } from "../src/dates/dates.types.js";

function unfold(ics: string): string[] {
  expect(ics.endsWith("\r\n")).toBe(true);
  // Every non-CRLF newline would break RFC 5545 line framing.
  expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  return ics.slice(0, -2).replace(/\r\n[ \t]/g, "").split("\r\n");
}

function unescapeText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === "n" || next === "N") {
        out += "\n";
      } else {
        out += next;
      }
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function getProperty(lines: string[], prefix: string): string | undefined {
  const line = lines.find((entry) => entry.startsWith(`${prefix}:`));
  return line?.slice(prefix.length + 1);
}

const FIXED_NOW = new Date("2026-12-22T09:02:11.999Z");

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    documentId: "doc-1",
    type: "RENEWAL",
    title: "Annual contract renewal",
    documentTitle: "Service Agreement.pdf",
    page: 4,
    date: "2027-04-25",
    ...overrides,
  };
}

describe("buildCalendar", () => {
  it("returns a valid empty calendar for empty input", () => {
    const ics = buildCalendar([], FIXED_NOW);
    expect(unfold(ics)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//DocLens//Key Dates//EN",
      "CALSCALE:GREGORIAN",
      "END:VCALENDAR",
    ]);
  });

  it("emits RFC 5545 properties, UTC DTSTAMP, VALARM, and TRANSP:TRANSPARENT", () => {
    const nowWithOffset = new Date("2026-12-22T00:30:00+05:30");
    const ics = buildCalendar([makeEvent()], nowWithOffset);
    const lines = unfold(ics);

    expect(getProperty(lines, "VERSION")).toBe("2.0");
    expect(getProperty(lines, "PRODID")).toBeTruthy();
    expect(getProperty(lines, "CALSCALE")).toBe("GREGORIAN");
    expect(getProperty(lines, "DTSTAMP")).toBe("20261221T190000Z");
    expect(getProperty(lines, "DTSTART;VALUE=DATE")).toBe("20270425");
    expect(getProperty(lines, "DTEND;VALUE=DATE")).toBe("20270426");
    expect(getProperty(lines, "SUMMARY")).toBe("Annual contract renewal");
    expect(unescapeText(getProperty(lines, "DESCRIPTION") ?? "")).toBe(
      "Type: Renewal\nDocument: Service Agreement.pdf\nPage: 4",
    );
    expect(getProperty(lines, "TRANSP")).toBe("TRANSPARENT");

    const alarmStart = lines.indexOf("BEGIN:VALARM");
    const alarmEnd = lines.indexOf("END:VALARM");
    expect(alarmStart).toBeGreaterThan(-1);
    expect(alarmEnd).toBeGreaterThan(alarmStart);
    const alarmLines = lines.slice(alarmStart, alarmEnd + 1);
    expect(getProperty(alarmLines, "ACTION")).toBe("DISPLAY");
    expect(getProperty(alarmLines, "TRIGGER")).toBe("-P7D");
    expect(lines.filter((l) => l === "BEGIN:VALARM")).toHaveLength(1);
  });

  it("omits page from DESCRIPTION when page is null", () => {
    const ics = buildCalendar(
      [makeEvent({ type: "PAYMENT_DUE", page: null, documentTitle: "Invoice.docx" })],
      FIXED_NOW,
    );
    const lines = unfold(ics);
    expect(unescapeText(getProperty(lines, "DESCRIPTION") ?? "")).toBe(
      "Type: Payment due\nDocument: Invoice.docx",
    );
  });

  it("maps every key date type to a readable label", () => {
    const expected: Array<[CalendarEvent["type"], string]> = [
      ["RENEWAL", "Type: Renewal"],
      ["EXPIRY", "Type: Expiry"],
      ["PAYMENT_DUE", "Type: Payment due"],
      ["NOTICE_DEADLINE", "Type: Notice deadline"],
      ["OTHER_DEADLINE", "Type: Other deadline"],
    ];

    for (const [type, label] of expected) {
      const lines = unfold(buildCalendar([makeEvent({ type })], FIXED_NOW));
      expect(unescapeText(getProperty(lines, "DESCRIPTION") ?? "")).toContain(label);
    }
  });

  it("computes exclusive next day in UTC across month ends, year ends, and 29 February", () => {
    const cases: Array<[string, string, string]> = [
      ["2027-01-31", "20270131", "20270201"],
      ["2027-04-30", "20270430", "20270501"],
      ["2026-12-31", "20261231", "20270101"],
      ["2027-02-28", "20270228", "20270301"],
      ["2028-02-28", "20280228", "20280229"],
      ["2028-02-29", "20280229", "20280301"],
    ];

    for (const [date, start, end] of cases) {
      const lines = unfold(buildCalendar([makeEvent({ date })], FIXED_NOW));
      expect(getProperty(lines, "DTSTART;VALUE=DATE")).toBe(start);
      expect(getProperty(lines, "DTEND;VALUE=DATE")).toBe(end);
    }
  });

  it("rejects impossible dates", () => {
    expect(() => buildCalendar([makeEvent({ date: "2027-02-29" })], FIXED_NOW)).toThrow();
  });

  it("escapes special characters, replaces tabs with spaces, removes control characters, and prevents property injection", () => {
    const injectedTitle = "x\r\nATTENDEE:evil";
    const complexDoc = "Lease\\v2; north, a\tb\u0000\u0007\u001F\u007F\r\nBEGIN:VEVENT\rSUMMARY:spoof";
    const ics = buildCalendar(
      [makeEvent({ title: injectedTitle, documentTitle: complexDoc, page: 2 })],
      FIXED_NOW,
    );
    const lines = unfold(ics);

    expect(lines.some((line) => line.startsWith("ATTENDEE:"))).toBe(false);
    expect(lines.filter((line) => line === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("SUMMARY:"))).toHaveLength(1);
    expect(getProperty(lines, "SUMMARY")).toBe("x\\nATTENDEE:evil");
    expect(unescapeText(getProperty(lines, "SUMMARY") ?? "")).toBe("x\nATTENDEE:evil");
    expect(getProperty(lines, "DESCRIPTION")).toBe(
      "Type: Renewal\\nDocument: Lease\\\\v2\\; north\\, a b\\nBEGIN:VEVENT\\nSUMMARY:spoof\\nPage: 2",
    );
    expect(unescapeText(getProperty(lines, "DESCRIPTION") ?? "")).toBe(
      "Type: Renewal\nDocument: Lease\\v2; north, a b\nBEGIN:VEVENT\nSUMMARY:spoof\nPage: 2",
    );
  });

  it("folds lines at 75 UTF-8 octets without splitting multi-byte Hindi or emoji characters", () => {
    const hindiTitle = "वार्षिक किराया समझौता नवीनीकरण की अंतिम सूचना और भुगतान तिथि विवरण";
    const emojiTitle = "📅🔔 Renewal reminder for main office lease agreement deadline 2027 ✅📌🗓️";
    const ics = buildCalendar(
      [
        makeEvent({ documentId: "doc-hi", title: hindiTitle }),
        makeEvent({ documentId: "doc-em", title: emojiTitle }),
      ],
      FIXED_NOW,
    );

    const rawLines = ics.slice(0, -2).split("\r\n");
    expect(rawLines.length).toBeGreaterThan(10);
    for (const line of rawLines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
      expect(Buffer.from(line, "utf8").toString("utf8")).toBe(line);
      expect(line).not.toContain("\uFFFD");
    }

    const unfolded = unfold(ics);
    const summaries = unfolded
      .filter((line) => line.startsWith("SUMMARY:"))
      .map((line) => unescapeText(line.slice("SUMMARY:".length)));
    expect(summaries).toEqual([hindiTitle, emojiTitle]);
  });

  it("builds stable sha256 UIDs and disambiguates duplicate keys in input order", () => {
    const base = createHash("sha256").update("doc-1\x00RENEWAL\x002027-04-25", "utf8").digest("hex");
    const other = createHash("sha256").update("doc-1\x00EXPIRY\x002027-04-25", "utf8").digest("hex");

    const ics = buildCalendar(
      [
        makeEvent({ title: "First renewal" }),
        makeEvent({ title: "Second renewal" }),
        makeEvent({ type: "EXPIRY", title: "Expiry same day" }),
        makeEvent({ title: "Third renewal" }),
      ],
      FIXED_NOW,
    );
    const uids = unfold(ics)
      .filter((line) => line.startsWith("UID:"))
      .map((line) => line.slice("UID:".length));

    expect(uids).toEqual([
      `${base}@doclens`,
      `${base}-2@doclens`,
      `${other}@doclens`,
      `${base}-3@doclens`,
    ]);
  });
});
