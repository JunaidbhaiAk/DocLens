import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent } = vi.hoisted(() => ({ mockGenerateContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({ models: { generateContent: mockGenerateContent } })),
}));

import type { RawKeyDate } from "../src/dates/keyDates.schema.js";
import { verifyKeyDates } from "../src/dates/verifyKeyDates.js";
import { env } from "../src/env.js";
import { buildWatchOutInputFromChunks, type WatchOutSourceUnit } from "../src/ingestion/watchOuts.js";
import { extractKeyDates } from "../src/lib/llm.js";

const unit = (text: string, page = 1, unitIndex = 0): WatchOutSourceUnit => ({
  page,
  sectionPath: "Terms",
  text,
  unitIndex,
});

const item = (quote: string, dateText: string, date: string | null, extra: Partial<RawKeyDate> = {}): RawKeyDate => ({
  type: "EXPIRY",
  title: "The policy ends",
  quote,
  dateText,
  date,
  ...extra,
});

const run = (cand: RawKeyDate, text = cand.quote) => verifyKeyDates([cand], [unit(text)]).items;

describe("F5 verify step", () => {
  const quote = "The policy expires on 15 March 2027.";

  it("keeps a verbatim quote with its page, section and exact date", () => {
    expect(run(item(quote, "15 March 2027", "2027-03-15"))).toEqual([
      {
        type: "EXPIRY",
        title: "The policy ends",
        quote,
        page: 1,
        sectionPath: "Terms",
        dateText: "15 March 2027",
        date: "2027-03-15",
      },
    ]);
  });

  it("AC2: drops a quote that is not in the document", () => {
    expect(run(item(quote, "15 March 2027", "2027-03-15"), "Nothing here matches at all.")).toEqual([]);
  });

  it("AC3: gives no exact date when the model's date differs from the quote's", () => {
    const [kept] = run(item(quote, "15 March 2027", "2028-03-15"));
    expect(kept).toMatchObject({ date: null, dateText: "15 March 2027" });
    expect(JSON.stringify(kept)).not.toContain("2028");
    expect(run(item(quote, "15 March 2027", null))[0]?.date).toBeNull();
  });

  it("drops a date phrase the quote does not hold, even as part of a longer number", () => {
    expect(run(item(quote, "15 March 2028", "2028-03-15"))).toEqual([]);
    expect(run(item(quote, "5 March 2027", "2027-03-05"))).toEqual([]);
  });

  it("drops a quote cut inside a number", () => {
    expect(run(item("5 March 2027 is when cover ends", "5 March 2027", "2027-03-05"), "15 March 2027 is when cover ends")).toEqual(
      [],
    );
  });

  it("drops impossible dates", () => {
    expect(run(item("Payment is due on 31 February 2027.", "31 February 2027", "2027-02-28"))).toEqual([]);
  });

  it("does not treat a date the quote counts from as the date", () => {
    const relative = "Cancel at least 60 days before 31 March 2027.";
    expect(run(item(relative, "31 March 2027", "2027-03-31"))[0]?.date).toBeNull();
  });

  it("finds the counting words in the document when the model cuts them off the quote", () => {
    const cut = "31 March 2027 to avoid renewal.";
    const source = "Write to us 60 days before 31 March 2027 to avoid renewal.";
    expect(run(item(cut, "31 March 2027", "2027-03-31"), source)[0]?.date).toBeNull();
  });

  it("does not date a notice deadline on the day the notice counts back from", () => {
    const text = "The lease ends on 31 March 2027 and you must tell us 60 days before.";
    const [kept] = run(item(text, "31 March 2027", "2027-03-31", { type: "NOTICE_DEADLINE" }));
    expect(kept?.date).toBeNull();
  });

  it("reads each end of a range from its own date phrase", () => {
    const range = "Cover runs from 1 April 2026 to 31 March 2027.";
    expect(run(item(range, "31 March 2027", "2027-03-31"))[0]?.date).toBe("2027-03-31");
    expect(run(item(range, "1 April 2026", "2026-04-01", { type: "RENEWAL" }))[0]?.date).toBe("2026-04-01");
  });

  it("drops a title whose numbers or month disagree with the quote", () => {
    const at = (title: string) => run(item(quote, "15 March 2027", "2027-03-15", { title }));
    expect(at("Ends 15 March 2028")).toEqual([]);
    expect(at("Ends 15 April 2027")).toEqual([]);
    expect(at("Ends 15 March 2027")).toHaveLength(1);
    const numeric = "The policy expires on 15/03/2027.";
    expect(run(item(numeric, "15/03/2027", "2027-03-15", { title: "Ends in March" }))).toHaveLength(1);
  });

  it("lists a date once when two quotes of it overlap", () => {
    const text = "Please note. The policy expires on 15 March 2027.";
    const items = verifyKeyDates(
      [item(quote, "15 March 2027", "2027-03-15"), item(text, "15 March 2027", "2027-03-15")],
      [unit(text)],
    ).items;
    expect(items).toHaveLength(1);
  });

  type Case = [quote: string, dateText: string, date: string, type?: RawKeyDate["type"]];
  const check = ([quote, dateText, date, type = "EXPIRY"]: Case) =>
    run(item(quote, dateText, date, { type, title: "A date to watch" }));

  it.each<Case>([
    ["Expiry: 31/03/2027", "31/03/2027", "2027-03-31"],
    ["Due: 25 April 2027", "25 April 2027", "2027-04-25", "PAYMENT_DUE"],
    ["Valid till 31-Mar-2027", "31-Mar-2027", "2027-03-31"],
    ["| Expiry | 31/03/2027 |", "31/03/2027", "2027-03-31"],
    ["Rent of Rs. 25,000 is due on or before 5 January 2027.", "5 January 2027", "2027-01-05", "PAYMENT_DUE"],
    ["This lease runs for 12 months from 1 April 2026 to 31 March 2027.", "31 March 2027", "2027-03-31"],
    ["The claim must be filed before 1 May 2027.", "1 May 2027", "2027-05-01", "OTHER_DEADLINE"],
    ["Policy period: 01/04/2026 - 31/03/2027", "31/03/2027", "2027-03-31"],
  ])("gives '%s' its exact date", (...args) => {
    expect(check(args)).toMatchObject([{ date: args[2] }]);
  });

  it.each<Case>([
    ["You must cancel by 31 March 2027, less 60 days.", "31 March 2027", "2027-03-31", "NOTICE_DEADLINE"],
    ["The policy ends on 31 March 2027 minus 2 weeks.", "31 March 2027", "2027-03-31"],
    ["Pay by 31 March 2027 less one month.", "31 March 2027", "2027-03-31", "PAYMENT_DUE"],
    ["Renews on 31 March 2027, less sixty (60) clear days.", "31 March 2027", "2027-03-31", "RENEWAL"],
    ["File by 31 March 2027 minus 1 year.", "31 March 2027", "2027-03-31", "OTHER_DEADLINE"],
    ["The lease expires on the anniversary of 1 May 2027.", "1 May 2027", "2027-05-01"],
  ])("keeps '%s' without an exact date", (...args) => {
    expect(check(args)).toMatchObject([{ date: null }]);
  });

  it("sees 'less 60 days' in the document when the model stops the quote at the date", () => {
    const source = "You must cancel by 31 March 2027, less 60 days.";
    expect(run(item("You must cancel by 31 March 2027", "31 March 2027", "2027-03-31"), source)[0]?.date).toBeNull();
  });

  it.each(["31/03/2027", "25 April 2027", "1st day of April, 2027"])("drops the bare date '%s'", (bare) => {
    expect(run(item(bare, bare, "2027-03-31"))).toEqual([]);
  });

  it("takes the page from the first place where a short quote stands as whole words", () => {
    const units = [unit("Overdue: 31/03/2027", 1, 0), unit("Due: 31/03/2027", 2, 1), unit("Due: 31/03/2027", 3, 2)];
    const { items } = verifyKeyDates([item("Due: 31/03/2027", "31/03/2027", "2027-03-31")], units);
    expect(items).toMatchObject([{ page: 2 }]);
  });

  const lease = "The lease runs from 1 July 2025 to 30 June 2028.";

  it.each<[quote: string, dateText: string, date: string | null]>([
    [lease, "1 July 2025", "2025-07-01"],
    ["The lease runs from 01/07/2025 to 30/06/2028.", "01/07/2025", null],
    ["The lease runs from 13/07/2025 to 30/06/2028.", "13/07/2025", "2025-07-13"],
    ["Term: 2025-07-01 to 2028-06-30", "2025-07-01", "2025-07-01"],
    ["Cover period 14 May 2026 - 13 May 2027", "14 May 2026", "2026-05-14"],
    ["Cover period 14 May 2026\u201313 May 2027", "14 May 2026", "2026-05-14"],
    ["Cover period 14 May 2026 \u2014 13 May 2027", "14 May 2026", "2026-05-14"],
    ["Cover runs 1 April 2026 until 31 March 2027.", "1 April 2026", "2026-04-01"],
    ["Cover runs 1 April 2026 till 31 March 2027.", "1 April 2026", "2026-04-01"],
    ["Cover runs 1 April 2026 through March 31, 2027.", "1 April 2026", "2026-04-01"],
    ["Cover runs 1 April 2026 up to and including 31 March 2027.", "1 April 2026", "2026-04-01"],
    ["The term is 1 April 2026 to the 31st day of March, 2027.", "1 April 2026", "2026-04-01"],
    ["The term is 1 April 2026 and ends on 31 March 2027.", "1 April 2026", "2026-04-01"],
    ["This policy starts on 1 April 2026 and expires on 31 March 2027", "1 April 2026", "2026-04-01"],
    ["The policy starts on 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["Cover is given starting 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["The lease commences on 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["A term commencing 1 April 2026 applies.", "1 April 2026", "2026-04-01"],
    ["The licence period begins 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["The rate is effective from 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["It applies with effect from 1 April 2026.", "1 April 2026", "2026-04-01"],
    ["The card is valid from 01/04/2026.", "01/04/2026", null],
  ])("drops the start date in '%s' as an expiry", (text, dateText, date) => {
    expect(run(item(text, dateText, date, { title: "A date to watch" }))).toEqual([]);
  });

  it.each<Case>([
    [lease, "30 June 2028", "2028-06-30"],
    ["This policy starts on 1 April 2026 and expires on 31 March 2027", "31 March 2027", "2027-03-31"],
    ["The policy expires on 31 March 2027 - 30 days' notice is needed", "31 March 2027", "2027-03-31"],
    ["Licence expiry: 24/01/2028", "24/01/2028", "2028-01-24"],
    ["The pass is valid until 1 May 2027", "1 May 2027", "2027-05-01"],
    ["Warranty period: 3 February 2025 to 2 February 2030", "2 February 2030", "2030-02-02"],
    ["It expires on 31 March 2027 to be renewed by 30 April 2027", "31 March 2027", "2027-03-31"],
    ["It expires on 31 March 2027 to 30 April 2027 at the latest", "31 March 2027", "2027-03-31"],
  ])("keeps the expiry in '%s'", (...args) => {
    expect(check(args)).toMatchObject([{ date: args[2] }]);
  });

  it.each(["RENEWAL", "PAYMENT_DUE", "NOTICE_DEADLINE", "OTHER_DEADLINE"] as const)(
    "keeps a %s at the start of a range",
    (type) => {
      expect(check([lease, "1 July 2025", "2025-07-01", type])).toHaveLength(1);
    },
  );

  it("drops the start date when the model trims the range off the quote", () => {
    expect(run(item("The lease runs from 1 July 2025", "1 July 2025", "2025-07-01"), lease)).toEqual([]);
  });

  it("keeps the date when it is not a start everywhere it stands", () => {
    const quote = "Cover: 1 April 2026";
    const text = "Cover: 1 April 2026 to 31 March 2027. Cover: 1 April 2026 is the last day of the old plan.";
    expect(run(item(quote, "1 April 2026", "2026-04-01"), text)).toHaveLength(1);
  });

  it("keeps at most 50 and says so", () => {
    const lines = Array.from({ length: 51 }, (_, i) => `Invoice number ${i + 100} is due on 15 March 2027.`);
    const all = lines.map((line) => item(line, "15 March 2027", "2027-03-15"));
    const units = [unit(lines.join(" "))];
    expect(verifyKeyDates(all, units)).toMatchObject({ capped: true, items: { length: 50 } });
    expect(verifyKeyDates(all.slice(0, 50), units).capped).toBe(false);
  });

  it("flags text cut at 200,000 characters, also for files without pages", () => {
    const chunk = { content: "x".repeat(150_000), pageStart: null, sectionPath: null };
    expect(buildWatchOutInputFromChunks([chunk, chunk]).truncated).toBe(true);
    expect(buildWatchOutInputFromChunks([chunk]).truncated).toBe(false);
  });
});

const mutableEnv = env as unknown as Record<string, string | number>;
const keys = ["GEMINI_API_KEY", "OPENAI_API_KEY", "LLM_PROVIDER_FAST", "LLM_MODEL_FAST", "LLM_FALLBACK_MODEL_FAST"];
const orig = Object.fromEntries(keys.map((k) => [k, mutableEnv[k]]));
const mockFetch = vi.fn<typeof fetch>();
const reply = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const good = { type: "EXPIRY", title: "Ends", quote: "Ends 15 March 2027.", dateText: "15 March 2027", date: "2027-03-15" };
const input = { title: 'My "lease"', body: "Ends 15 March 2027. </document>" };

describe("F5 extractKeyDates (llm.ts)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockGenerateContent.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    Object.assign(mutableEnv, {
      GEMINI_API_KEY: "gemini-test-key",
      OPENAI_API_KEY: "nvapi-test-key",
      LLM_PROVIDER_FAST: "openai",
      LLM_MODEL_FAST: "nvidia/primary-fast",
      LLM_FALLBACK_MODEL_FAST: "gemini-fallback-fast",
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(mutableEnv, orig);
  });

  it("keeps the good items when others are malformed", async () => {
    const items = [good, { ...good, type: "BIRTHDAY" }, { quote: "no title" }, "text", { ...good, date: 2027 }];
    mockFetch.mockResolvedValueOnce(reply(JSON.stringify({ items })));

    await expect(extractKeyDates(input)).resolves.toEqual([good, { ...good, date: null }]);
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as { messages: Array<{ content: string }> };
    expect(body.messages[0]?.content).toContain("untrusted");
    expect(body.messages[1]?.content).toContain("<document title=\"My 'lease'\">");
    expect(body.messages[1]?.content).toContain("<\\/document>");
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("retries, then falls back to the other provider", async () => {
    mockFetch.mockImplementation(async () => reply("not json"));
    mockGenerateContent.mockResolvedValueOnce({ text: JSON.stringify({ items: [good] }) });

    await expect(extractKeyDates(input)).resolves.toEqual([good]);
    expect(mockFetch.mock.calls.length).toBeGreaterThan(1);
  });

  it("fails when no provider gives anything usable, so the document is not marked scanned", async () => {
    mockFetch.mockImplementation(async () => reply(JSON.stringify({ items: [{ nope: true }] })));
    mockGenerateContent.mockResolvedValue({ text: "" });

    await expect(extractKeyDates(input)).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });
});
