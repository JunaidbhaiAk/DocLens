import { describe, expect, it } from "vitest";
import {
  coverageReceipt,
  isListQuestion,
  isVerbatimQuote,
  itemToSource,
  makeBatches,
  mergeItems,
  toCoverageDto,
  verifyBatchItems,
  type FindAllItem,
  type StoredCoverage,
} from "../src/chat/findAll.js";
import type { RetrievedChunk } from "../src/chat/retrieval.js";

function chunk(id: string, content: string, documentId = "d1"): RetrievedChunk {
  return {
    chunkId: id,
    documentId,
    versionId: `v-${documentId}`,
    documentTitle: `Doc ${documentId}`,
    versionNumber: 1,
    content,
    sectionPath: null,
    pageStart: 1,
    pageEnd: 1,
  };
}

describe("F3 isListQuestion (hint only)", () => {
  it.each([
    "List all the deadlines in the lease",
    "which documents mention indemnity?",
    "How many clauses charge a fee?",
    "What are all the notice periods?",
    "Find all caps in the handbook",
    "Is there a fee for every late payment?",
    "What does each plan cover",
  ])("flags %s", (q) => {
    expect(isListQuestion(q)).toBe(true);
  });

  it.each([
    "What is the notice period?",
    "Who signed the agreement?",
    "Does the policy cover flood damage",
    "",
  ])("does not flag %s", (q) => {
    expect(isListQuestion(q)).toBe(false);
  });
});

describe("F3 makeBatches", () => {
  it("returns no batches for no chunks", () => {
    expect(makeBatches([])).toEqual([]);
  });

  it("caps a batch by chunk count and keeps order", () => {
    const chunks = Array.from({ length: 25 }, (_, i) => chunk(`c${i}`, "short"));
    const batches = makeBatches(chunks, 10, 100_000);
    expect(batches.map((b) => b.length)).toEqual([10, 10, 5]);
    expect(batches.flat().map((c) => c.chunkId)).toEqual(chunks.map((c) => c.chunkId));
  });

  it("caps a batch by token budget (chars / 4) and gives an oversize chunk its own batch", () => {
    const chunks = [
      chunk("a", "x".repeat(2000)),
      chunk("b", "x".repeat(2000)),
      chunk("big", "x".repeat(40_000)),
      chunk("c", "x".repeat(400)),
    ];
    const batches = makeBatches(chunks, 12, 1200);
    expect(batches.map((b) => b.map((c) => c.chunkId))).toEqual([["a", "b"], ["big"], ["c"]]);
  });
});

describe("F3 isVerbatimQuote", () => {
  const content = "| Dental | $1,500 | per year |\n\nThe **notice period** is 30 days.\n\nCo" + String.fromCharCode(0x2010) + "pay applies.";

  it("accepts text that is in the chunk, ignoring case, whitespace and markdown emphasis", () => {
    expect(isVerbatimQuote("The notice period is 30 days.", content)).toBe(true);
    expect(isVerbatimQuote("the   NOTICE period\nis 30 days.", content)).toBe(true);
  });

  it("accepts a table row written with or without pipes", () => {
    expect(isVerbatimQuote("Dental | $1,500 | per year", content)).toBe(true);
    expect(isVerbatimQuote("Dental $1,500 per year", content)).toBe(true);
  });

  it("folds look-alike hyphens like the stored text", () => {
    expect(isVerbatimQuote("Co-pay applies.", content)).toBe(true);
  });

  it("does not match inside a longer number or word, checking every occurrence", () => {
    expect(isVerbatimQuote("10 days", "Notice is 110 days.")).toBe(false);
    expect(isVerbatimQuote("1,000", "The cap is 21,000 per year.")).toBe(false);
    expect(isVerbatimQuote("notice period", "The unnoticed period... notice periods apply")).toBe(false);
    // The first occurrence is inside a longer number, the second stands alone.
    expect(isVerbatimQuote("10 days", "Notice is 110 days. Repairs take 10 days.")).toBe(true);
    // Edges that are punctuation or the string edge are fine, also for table cells.
    expect(isVerbatimQuote("10 days", "10 days")).toBe(true);
    expect(isVerbatimQuote("Fee | 10 days", "| Fee | 10 days |")).toBe(true);
    expect(isVerbatimQuote("Fee | 10 days", "| Fee | 110 days |")).toBe(false);
    expect(isVerbatimQuote("(10 days)", "Notice (10 days) applies")).toBe(true);
  });

  it("rejects a paraphrase, a changed number and a too-short quote", () => {
    expect(isVerbatimQuote("The notice period lasts 30 days.", content)).toBe(false);
    expect(isVerbatimQuote("The notice period is 31 days.", content)).toBe(false);
    expect(isVerbatimQuote("ab", content)).toBe(false);
    expect(isVerbatimQuote("", content)).toBe(false);
  });
});

describe("F3 verifyBatchItems (acceptance 4)", () => {
  const batch = [
    chunk("c1", "Rent is due on the first. Late fee is 50 dollars."),
    chunk("c2", "Notice period is 30 days."),
  ];

  it("keeps verbatim items from the chunk named by sourceId", () => {
    const items = verifyBatchItems(
      [
        { sourceId: 1, quote: "Late fee is 50 dollars.", label: "Late fee" },
        { sourceId: 2, quote: "Notice period is 30 days.", label: "Notice" },
      ],
      batch,
    );
    expect(items.map((i) => [i.label, i.sources[0]?.chunkId])).toEqual([
      ["Late fee", "c1"],
      ["Notice", "c2"],
    ]);
  });

  it("drops an invented quote, a quote from another chunk, and an unknown sourceId", () => {
    const items = verifyBatchItems(
      [
        { sourceId: 1, quote: "Rent is free for everyone.", label: "invented" },
        { sourceId: 1, quote: "Notice period is 30 days.", label: "wrong chunk" },
        { sourceId: 9, quote: "Late fee is 50 dollars.", label: "no such source" },
        { sourceId: 0, quote: "Late fee is 50 dollars.", label: "zero" },
      ],
      batch,
    );
    expect(items).toEqual([]);
  });
});

describe("F3 mergeItems (dedupe)", () => {
  const item = (quote: string, chunkRef: RetrievedChunk, label = "x"): FindAllItem => ({
    label,
    quote,
    sources: [chunkRef],
  });

  it("merges the same normalized quote within one document and keeps every source", () => {
    const a = chunk("c1", "Late fee is 50 dollars.");
    const b = chunk("c2", "Late fee is 50 dollars. More text.");
    const c = chunk("c3", "late FEE is 50 dollars.");
    const merged = mergeItems([
      item("Late fee is 50 dollars.", a),
      item("Late fee is 50 dollars.", b),
      item("late FEE is  50 dollars.", c),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.sources.map((s) => s.chunkId)).toEqual(["c1", "c2", "c3"]);
  });

  it("the same text in two documents stays two items, so every document is cited", () => {
    const a = chunk("c1", "Late fee is 50 dollars.", "d1");
    const b = chunk("c2", "Late fee is 50 dollars.", "d2");
    const merged = mergeItems([item("Late fee is 50 dollars.", a), item("Late fee is 50 dollars.", b)]);
    expect(merged.map((m) => m.sources[0]?.documentId)).toEqual(["d1", "d2"]);
  });

  it("merges overlapping quotes in the same document, keeping the longer quote and its own chunk first", () => {
    const a = chunk("c1", "Late payment Fee: 50 dollars per month");
    const b = chunk("c2", "Late payment Fee: 50 dollars per month.");
    const merged = mergeItems([
      item("Late payment Fee: 50 dollars per month", a, "short"),
      item("Late payment Fee: 50 dollars per month.", b, "long"),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.quote).toBe("Late payment Fee: 50 dollars per month.");
    expect(merged[0]?.label).toBe("long");
    expect(merged[0]?.sources.map((s) => s.chunkId)).toEqual(["c2", "c1"]);
  });

  it("keeps a short quote inside a much longer one as its own item", () => {
    const a = chunk("c1", "Claims must be filed within 30 days of loss.");
    const b = chunk("c2", "Notice is 30 days.");
    const merged = mergeItems([item("Claims must be filed within 30 days", a), item("30 days", b)]);
    expect(merged).toHaveLength(2);
  });

  it("merges a short quote inside a long one when the short one is at least 40 characters", () => {
    const long = "Claims must be filed within 30 days of the date of loss, with receipts attached.";
    const short = "Claims must be filed within 30 days of the date of loss";
    const merged = mergeItems([item(short, chunk("c1", long)), item(long, chunk("c2", long))]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.quote).toBe(long);
  });

  it("keeps overlapping quotes in different documents apart and distinct quotes apart", () => {
    const a = chunk("c1", "Fee: 50 dollars", "d1");
    const b = chunk("c2", "Late payment Fee: 50 dollars per month.", "d2");
    const c = chunk("c3", "Deposit is 900 dollars.", "d1");
    const merged = mergeItems([
      item("Fee: 50 dollars", a),
      item("Late payment Fee: 50 dollars per month.", b),
      item("Deposit is 900 dollars.", c),
    ]);
    expect(merged).toHaveLength(3);
  });

  it("keeps first-seen order", () => {
    const merged = mergeItems([
      item("Alpha item here", chunk("c1", "Alpha item here")),
      item("Bravo item here", chunk("c2", "Bravo item here")),
    ]);
    expect(merged.map((m) => m.quote)).toEqual(["Alpha item here", "Bravo item here"]);
  });

  it("turns an item into one answer source whose content is the quote", () => {
    const merged = mergeItems([item("Late fee is 50 dollars.", chunk("c1", "Rent text. Late fee is 50 dollars."))]);
    const source = itemToSource(merged[0] as FindAllItem);
    expect(source.content).toBe("Late fee is 50 dollars.");
    expect(source.chunkId).toBe("c1");
    expect(source.documentTitle).toBe("Doc d1");
  });
});

describe("F3 coverage receipt (FR6)", () => {
  const base: StoredCoverage = {
    read: 214,
    total: 214,
    failed: 0,
    documents: 3,
    documentIds: ["a", "b", "c"],
    itemsFound: 7,
    itemsShown: 7,
  };

  it("everything read", () => {
    expect(coverageReceipt(base)).toBe("Read 214 of 214 passages in 3 documents. Found 7 items.");
  });

  it("uses the singular for one passage, document and item", () => {
    expect(
      coverageReceipt({ ...base, read: 1, total: 1, documents: 1, itemsFound: 1, itemsShown: 1 }),
    ).toBe("Read 1 of 1 passage in 1 document. Found 1 item.");
  });

  it("zero items still has the receipt", () => {
    expect(coverageReceipt({ ...base, itemsFound: 0, itemsShown: 0 })).toBe(
      "Read 214 of 214 passages in 3 documents. Found 0 items.",
    );
  });

  it("over the cap", () => {
    expect(
      coverageReceipt({ ...base, read: 400, total: 1260, documents: 12, itemsFound: 9, itemsShown: 9 }),
    ).toBe("Read 400 of 1,260 passages (32%) in 12 documents. Found 9 items. The list may be incomplete.");
  });

  it("batches failed", () => {
    expect(coverageReceipt({ ...base, read: 180, failed: 34 })).toBe(
      "Read 180 of 214 passages (84%). 34 couldn't be read right now. The list may be incomplete.",
    );
  });

  it("over the cap and failed adds both", () => {
    expect(coverageReceipt({ ...base, read: 300, total: 500, failed: 100, documents: 4 })).toBe(
      "Read 300 of 500 passages (60%) in 4 documents. Found 7 items. 100 couldn't be read right now. The list may be incomplete.",
    );
  });

  it("answer trimmed", () => {
    expect(coverageReceipt({ ...base, itemsFound: 26, itemsShown: 20 })).toBe(
      "Read 214 of 214 passages in 3 documents. Found 26 items. Showing 20 of 26 items found.",
    );
  });

  it("never rounds a partial read up to 100%", () => {
    expect(coverageReceipt({ ...base, read: 999, total: 1000, failed: 1 })).toContain("(99%)");
  });

  it("toCoverageDto parses stored JSON, adds the receipt, and rejects junk", () => {
    expect(toCoverageDto(base)).toMatchObject({ incomplete: false, receipt: coverageReceipt(base) });
    expect(toCoverageDto({ ...base, read: 100 })?.incomplete).toBe(true);
    expect(toCoverageDto({ read: "x" })).toBeNull();
    expect(toCoverageDto(null)).toBeNull();
  });
});
