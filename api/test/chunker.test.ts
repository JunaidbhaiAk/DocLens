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
