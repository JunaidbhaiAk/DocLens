import { describe, expect, it } from "vitest";
import type { RetrievedChunk } from "../src/chat/retrieval.js";
import {
  applyRerankOrder,
  bestExcerpt,
  mergeRanked,
  selectChunks,
} from "../src/chat/retrievalRank.js";

function chunk(id: string, over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: id,
    documentId: "doc-1",
    versionId: "v-1",
    documentTitle: "Handbook",
    versionNumber: 1,
    content: `Text of ${id}.`,
    sectionPath: null,
    pageStart: 1,
    pageEnd: 1,
    ...over,
  };
}

const ids = (chunks: RetrievedChunk[]) => chunks.map((c) => c.chunkId);

describe("mergeRanked", () => {
  it("puts a chunk found by both searches above one found by a single search", () => {
    const [a, b, c] = [chunk("a"), chunk("b"), chunk("c")];
    expect(ids(mergeRanked("something else entirely here now", [[a, b], [c, b]]))[0]).toBe("b");
  });

  it("gives no bonus for a heading: it is already part of the searched text", () => {
    const rent = chunk("rent", { sectionPath: "Lease > Rent" });
    const answer = chunk("answer", { sectionPath: "Lease > Early termination" });
    const ranked = mergeRanked("How many months of rent does early leaving cost?", [[answer, rent]]);
    expect(ids(ranked)).toEqual(["answer", "rent"]);
  });

  it("finds phrases in other scripts", () => {
    const filler = chunk("filler");
    const hit = chunk("hit", { content: "हर साल वार्षिक अवकाश 24 दिन का है।" });
    expect(ids(mergeRanked("वार्षिक अवकाश?", [[filler, hit]]))[0]).toBe("hit");
  });

  it("lifts a verbatim quoted phrase and a short question used as a phrase", () => {
    const filler = chunk("filler");
    const hit = chunk("hit", { content: "The security\n  deposit is refunded." });
    expect(ids(mergeRanked('What does "security deposit" mean here for me?', [[filler, hit]]))[0]).toBe("hit");
    expect(ids(mergeRanked("Security deposit?", [[filler, hit]]))[0]).toBe("hit");
    expect(
      ids(mergeRanked("Tell me about the security deposit in this contract", [[filler, hit]]))[0],
    ).toBe("filler");
  });

  it("cannot lift a weak match over a chunk that both searches put first", () => {
    const top = chunk("top");
    const named = chunk("named", { sectionPath: "Annual leave", content: "annual leave" });
    const others = Array.from({ length: 28 }, (_, i) => chunk(`o${i}`));
    const ranked = mergeRanked("annual leave", [[top, ...others, named], [top]]);
    expect(ids(ranked)[0]).toBe("top");
  });
});

describe("selectChunks", () => {
  const limits = { topK: 8, perDocument: 5 };

  it("fills every slot when only one document matches (F13)", () => {
    const ranked = Array.from({ length: 12 }, (_, i) => chunk(`c${i}`));
    expect(ids(selectChunks(ranked, limits))).toEqual(ids(ranked.slice(0, 8)));
  });

  it("keeps other documents ahead of the sixth chunk of one document", () => {
    const big = Array.from({ length: 10 }, (_, i) => chunk(`big${i}`));
    const small = [0, 1].map((i) => chunk(`small${i}`, { documentId: "doc-2" }));
    expect(ids(selectChunks([...big, ...small], limits))).toEqual([
      "big0", "big1", "big2", "big3", "big4", "small0", "small1", "big5",
    ]);
  });

  it("returns what there is when there are fewer chunks than slots", () => {
    expect(selectChunks([chunk("only")], limits)).toHaveLength(1);
    expect(selectChunks([], limits)).toEqual([]);
  });
});

describe("applyRerankOrder", () => {
  it("applies the order and keeps left-out candidates at the end", () => {
    expect(applyRerankOrder(["a", "b", "c", "d"], [2, 0])).toEqual(["c", "a", "b", "d"]);
  });

  it.each([
    ["empty", []],
    ["out of range", [0, 4]],
    ["negative", [-1, 0]],
    ["repeated", [1, 1]],
    ["not whole", [0.5]],
  ])("refuses an order that is %s", (_label, order) => {
    expect(applyRerankOrder(["a", "b", "c", "d"], order)).toBeNull();
  });
});

describe("bestExcerpt", () => {
  it("returns short text whole", () => {
    expect(bestExcerpt("Short text.", "text", 400)).toBe("Short text.");
  });

  it("shows the part with the most question words, not the start", () => {
    const content = `${"Filler deposit. ".repeat(60)}The security deposit is refunded in 30 days. ${"More filler. ".repeat(60)}`;
    const excerpt = bestExcerpt(content, "When is the security deposit refunded?", 400);
    expect(excerpt).toHaveLength(400);
    expect(excerpt).toContain("security deposit is refunded in 30 days");
  });

  it("falls back to the start when no question word appears", () => {
    expect(bestExcerpt("abc ".repeat(200), "zebra", 40)).toBe("abc ".repeat(10));
  });
});
