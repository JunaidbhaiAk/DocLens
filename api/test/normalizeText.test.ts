import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    // Every provider down: only the keyword leg runs, so these tests are about tsvector matching.
    embedQuery: vi.fn(async () => null),
    l2Normalize: (vec: number[]) => vec,
  };
});

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { retrieveChunks } from "../src/chat/retrieval.js";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { normalizeText } from "../src/lib/normalizeText.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("TECH-06 F14: normalizeText", () => {
  const table: Array<[string, string, string]> = [
    ["ligature ff", "\uFB00", "ff"],
    ["ligature fi", "\uFB01", "fi"],
    ["ligature fl", "\uFB02", "fl"],
    ["ligature ffi", "\uFB03", "ffi"],
    ["ligature ffl", "\uFB04", "ffl"],
    ["hyphen U+2010", "\u2010", "-"],
    ["non-breaking hyphen U+2011", "\u2011", "-"],
    ["figure dash U+2012", "\u2012", "-"],
    ["minus sign U+2212", "\u2212", "-"],
    ["soft hyphen U+00AD", "\u00AD", ""],
    ["no-break space U+00A0", "\u00A0", " "],
    ["figure space U+2007", "\u2007", " "],
    ["narrow no-break space U+202F", "\u202F", " "],
  ];

  it.each(table)("maps %s", (_name, input, expected) => {
    expect(normalizeText(`a${input}b`)).toBe(`a${expected}b`);
  });

  it("fixes the audit examples", () => {
    expect(normalizeText("co\u2010pay")).toBe("co-pay");
    expect(normalizeText("\uFB01nal \uFB03x")).toBe("final ffix");
    expect(normalizeText("re\u00ADsponsible")).toBe("responsible");
  });

  it("leaves everything else alone, including characters NFKC would rewrite", () => {
    const text = "Area 25 m\u00B2, \u00BD share, caf\u00E9, \u2013 en dash, \u2014 em dash, 100% \u00E9";
    expect(normalizeText(text)).toBe(text);
  });
});

describe("TECH-06 F14: keyword search matches across look-alike characters", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  async function ingest(email: string, text: string) {
    const user = await signupUser(email);
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from(text, "utf8"), "policy.md");
    await runIngestionPipeline(up.body.latestVersion.id as string);
    return user;
  }

  it("a plain query finds a document written with U+2010 and a ligature", async () => {
    const user = await ingest("nt1@example.com", "The co\u2010pay is 25 pounds and the \uFB01nal invoice follows.");

    const coPay = await retrieveChunks(user.id, "co-pay", []);
    const final = await retrieveChunks(user.id, "final invoice", []);

    expect(coPay.keywordCount).toBe(1);
    expect(final.keywordCount).toBe(1);
  });

  it("a query typed with U+2010 or a ligature finds plain text", async () => {
    const user = await ingest("nt2@example.com", "The co-pay is 25 pounds and the final invoice follows.");

    const coPay = await retrieveChunks(user.id, "co\u2010pay", []);
    const final = await retrieveChunks(user.id, "\uFB01nal invoice", []);

    expect(coPay.keywordCount).toBe(1);
    expect(final.keywordCount).toBe(1);
  });

  it("stored chunk text is normalized (no ligature or U+2010 left)", async () => {
    const user = await ingest("nt3@example.com", "The co\u2010pay is 25 and the \uFB01nal bill.");
    const chunk = await prisma.chunk.findFirstOrThrow({ where: { userId: user.id } });
    expect(chunk.content).toContain("co-pay");
    expect(chunk.content).toContain("final bill");
    expect(chunk.embedText).not.toMatch(/[\uFB00-\uFB04\u2010-\u2012]/);
  });
});
