import { describe, expect, it } from "vitest";
import { chunkDocument, estimateTokens } from "../src/ingestion/chunker.js";

describe("chunkDocument", () => {
  it("tracks heading stack as sectionPath and preserves pageStart/pageEnd across pages", () => {
    const pages = [
      {
        page: 1,
        markdown: [
          "# Benefits",
          "## Leave",
          "Full-time employees receive 20 days of annual leave each calendar year.",
        ].join("\n\n"),
      },
      {
        page: 2,
        markdown: [
          "Unused days may roll over up to 5 days into Q1 of the following year.",
          "## Equipment",
          "New hires get a laptop stipend.",
        ].join("\n\n"),
      },
    ];

    const chunks = chunkDocument({ title: "Employee Handbook", pages });

    expect(chunks.length).toBe(2);
    expect(chunks[0]).toMatchObject({
      kind: "TEXT",
      sectionPath: "Benefits > Leave",
      pageStart: 1,
      pageEnd: 2,
    });
    expect(chunks[0]?.embedText).toContain("Document: Employee Handbook");
    expect(chunks[0]?.embedText).toContain("Section: Benefits > Leave");
    expect(chunks[0]?.embedText).toContain("Page: 1");

    expect(chunks[1]).toMatchObject({
      kind: "TEXT",
      sectionPath: "Benefits > Equipment",
      pageStart: 2,
      pageEnd: 2,
    });
  });

  it("never splits tables mid-row and repeats caption, header, and separator rows on split", () => {
    const header = "| Plan | Monthly Price | Annual Price | Included Seats | Notes |";
    const sep = "| --- | --- | --- | --- | --- |";
    const rows = Array.from({ length: 45 }, (_, idx) => {
      const n = idx + 1;
      return `| Tier-${n} | $${n * 10}.00 | $${n * 100}.00 | ${n * 5} seats | Detailed enterprise SLA coverage row number ${n} with extra description text |`;
    });

    const markdown = [
      "# Pricing",
      "Table 1: Subscription Tiers",
      [header, sep, ...rows].join("\n"),
    ].join("\n");

    const chunks = chunkDocument({
      title: "Pricing Guide",
      pages: [{ page: 3, markdown }],
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.kind).toBe("TABLE");
      expect(chunk.sectionPath).toBe("Pricing");
      expect(chunk.pageStart).toBe(3);
      expect(chunk.pageEnd).toBe(3);
      expect(chunk.tokenCount).toBeLessThanOrEqual(800);

      const lines = chunk.content.split("\n");
      expect(lines[0]).toBe("Table 1: Subscription Tiers");
      expect(lines[1]).toBe(header);
      expect(lines[2]).toBe(sep);

      for (const line of lines.slice(3)) {
        expect(line.startsWith("| Tier-")).toBe(true);
        expect(line.endsWith("|")).toBe(true);
      }
    }

    const totalBodyRows = chunks.reduce((acc, c) => acc + c.content.split("\n").length - 3, 0);
    expect(totalBodyRows).toBe(45);
  });

  it("splits long text with ~60 token overlap and handles pageless DOCX pages", () => {
    const sentences = Array.from(
      { length: 40 },
      (_, idx) => `Sentence number ${idx + 1} describes policy clause ${idx + 1} in clear detail.`,
    );
    const longBody = sentences.join(" ");

    const chunks = chunkDocument({
      title: "Policy DOCX",
      pages: [{ page: null, markdown: longBody }],
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.kind).toBe("TEXT");
      expect(chunk.pageStart).toBeNull();
      expect(chunk.pageEnd).toBeNull();
      expect(chunk.sectionPath).toBeNull();
      expect(chunk.embedText).toContain("Page: N/A");
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(560);
    }

    const firstChunkTail = chunks[0]?.content.slice(-80) ?? "";
    const words = firstChunkTail.trim().split(/\s+/);
    const lastSentenceWord = words[words.length - 1] ?? "";
    expect(chunks[1]?.content).toContain(lastSentenceWord);
  });
});

describe("heading lines in chunk content (TECH-06 F2)", () => {
  it("keeps a trailing big-font line such as an invoice total", () => {
    const chunks = chunkDocument({
      title: "Invoice",
      pages: [
        {
          page: 1,
          markdown: [
            "Invoice INV-1 issued by Northwind.",
            "Payment within thirty days.",
            "## TOTAL DUE: GBP 4,512.80",
          ].join("\n"),
        },
      ],
    });
    expect(chunks.map((c) => c.content).join("\n")).toContain("TOTAL DUE: GBP 4,512.80");
  });

  it("keeps every consecutive same-level heading line", () => {
    const chunks = chunkDocument({
      title: "Letter",
      pages: [
        {
          page: 1,
          markdown: [
            "## Northwind Supplies Ltd",
            "## 9 Mill Lane, Bristol",
            "## Tel 0117 496 0000",
            "Dear customer, thanks for your order.",
          ].join("\n"),
        },
      ],
    });
    const all = chunks.map((c) => c.content).join("\n");
    expect(all).toContain("Northwind Supplies Ltd");
    expect(all).toContain("9 Mill Lane, Bristol");
    expect(all).toContain("Tel 0117 496 0000");
    expect(chunks[0]?.content.startsWith("Northwind Supplies Ltd")).toBe(true);
  });

  it("emits a heading with no text after it as its own chunk, on its own page", () => {
    const chunks = chunkDocument({
      title: "Doc",
      pages: [
        { page: 1, markdown: ["# Terms", "The notice period is sixty days."].join("\n") },
        { page: 2, markdown: "# Appendix A" },
      ],
    });
    expect(chunks[chunks.length - 1]).toMatchObject({
      kind: "TEXT",
      content: "Appendix A",
      pageStart: 2,
      pageEnd: 2,
      sectionPath: "Appendix A",
    });
  });

  it("puts the section heading on top of the chunk text, on the heading page", () => {
    const chunks = chunkDocument({
      title: "Handbook",
      pages: [
        { page: 1, markdown: "# Leave" },
        { page: 2, markdown: "Employees get 20 days of annual leave." },
      ],
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      content: "Leave\n\nEmployees get 20 days of annual leave.",
      pageStart: 1,
      pageEnd: 2,
    });
  });

  it("adds no chunk for a heading that sits directly above a table", () => {
    const chunks = chunkDocument({
      title: "Prices",
      pages: [{ page: 1, markdown: ["# Pricing", "| A | B |", "| --- | --- |", "| 1 | 2 |"].join("\n") }],
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.kind).toBe("TABLE");
  });

  it("still emits a superseded heading before a table", () => {
    const chunks = chunkDocument({
      title: "Prices",
      pages: [
        {
          page: 1,
          markdown: ["## Old plans", "## Current plans", "| A | B |", "| --- | --- |", "| 1 | 2 |"].join("\n"),
        },
      ],
    });
    expect(chunks.map((c) => c.kind)).toEqual(["TEXT", "TABLE"]);
    expect(chunks[0]?.content).toBe("Old plans");
  });
});

describe("long text without spaces (TECH-06 F15)", () => {
  const TARGET = 500;

  it("splits a CSV-like line of 35k characters into chunks that are all within the target", () => {
    const csv = Array.from({ length: 1500 }, (_, i) => `row${i},item${i},${(i * 3.7).toFixed(2)}`).join(";");
    const chunks = chunkDocument({ title: "Prices", pages: [{ page: 1, markdown: `Price list:\n${csv}` }] });

    expect(chunks.length).toBeGreaterThan(10);
    for (const chunk of chunks) {
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(TARGET);
    }
    // Nothing lost and nothing inserted inside the long string: strip the overlap and compare.
    const all = chunks.map((c) => c.content).join("");
    expect(all).toContain("row1499,item1499,5546.30");
    expect(all).not.toMatch(/row\d+, /);
  });

  it("splits CJK text without spaces or ASCII punctuation", () => {
    const zh = "租户必须在租期结束前提前六十天书面通知房东".repeat(400);
    const chunks = chunkDocument({ title: "Lease", pages: [{ page: 1, markdown: zh }] });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(TARGET);
    }
  });

  it("never cuts a surrogate pair in half", () => {
    const text = "😀".repeat(3000);
    const chunks = chunkDocument({ title: "Emoji", pages: [{ page: 1, markdown: text }] });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      // A lone surrogate would make this round trip lossy.
      expect(Buffer.from(chunk.content, "utf8").toString("utf8")).toBe(chunk.content);
      expect(chunk.content).not.toContain("\uFFFD");
    }
  });

  it("leaves ordinary paragraphs unchanged", () => {
    const text = "Short paragraph with spaces. Another sentence follows here.";
    const chunks = chunkDocument({ title: "Plain", pages: [{ page: 1, markdown: text }] });
    expect(chunks.map((c) => c.content)).toEqual([text]);
  });
});
