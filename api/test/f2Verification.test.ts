import { Prisma } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { validateCitations } from "../src/chat/citations.js";
import { verifyAnswerNumbers, type VerificationSourceInput } from "../src/chat/numberCheck.js";
import { extractSupportingText } from "../src/chat/supportingText.js";

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    embedQuery: vi.fn(async (text: string) => ({ column: "embedding" as const, vector: fakeEmbedText(text) })),
    l2Normalize: (vec: number[]) => vec,
  };
});

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    const ans = "Annual leave is 15 days per year [1].";
    onToken(ans);
    return ans;
  }),
  summarizeVersionChanges: vi.fn(async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
    diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
  ),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

const SOURCES: VerificationSourceInput[] = [
  {
    markerId: 1,
    documentTitle: "Benefits Handbook 2026",
    sectionPath: "3. Leave Entitlements",
    content:
      "Full-time staff receive 15 days of annual leave and 7,500 seats cost 2,812,500 total or 2.5 days.",
  },
  {
    markerId: 2,
    documentTitle: "Pricing Sheet",
    sectionPath: "4. CloudDesk",
    content: "CloudDesk unit rate is ₹375 per seat. Travel cap is $5,000 or 20% discount.",
  },
];

describe("F2 Verified Answers — Number Check, Calculation Check & Supporting Text", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("AC1 & AC2: verifies exact matches and flags missing numbers without mutating answer", () => {
    const ok = verifyAnswerNumbers("Annual leave is 15 days [1].", SOURCES);
    expect(ok).toEqual({
      totalNumbers: 1,
      unverifiedCount: 0,
      badCalculations: 0,
      items: [],
    });

    const bad = verifyAnswerNumbers("Annual leave is 18 days [1].", SOURCES);
    expect(bad?.totalNumbers).toBe(1);
    expect(bad?.unverifiedCount).toBe(1);
    expect(bad?.items[0]).toMatchObject({
      kind: "not_found",
      raw: "18",
      reason: "Not found in cited source [1]",
      citationMarkers: [1],
      unambiguous: true,
    });
  });

  it("a sum written with unit words between the numbers is checked as a calculation (eval Q26)", () => {
    const hotel: VerificationSourceInput[] = [
      { markerId: 1, documentTitle: "h", sectionPath: null, content: "| Meals | $75 per day |\n| Hotel | $240 per night |" },
    ];
    expect(verifyAnswerNumbers("$75 per day + $240 per night = $315 [1]", hotel)).toMatchObject({
      unverifiedCount: 0,
      badCalculations: 0,
    });
    // A bare result is still unverifiable, which is why the answer prompt requires the calculation.
    expect(verifyAnswerNumbers("The combined total is $315 [1].", hotel)?.unverifiedCount).toBe(1);
  });

  it("AC3 & AC4: validates correct multi-source arithmetic and catches wrong calculations", () => {
    const good = verifyAnswerNumbers("7,500 [1] × ₹375 [2] = ₹28,12,500", SOURCES);
    expect(good).toEqual({
      totalNumbers: 3,
      unverifiedCount: 0,
      badCalculations: 0,
      items: [],
    });

    const wrong = verifyAnswerNumbers("7,500 [1] × ₹375 [2] = ₹28,00,000", SOURCES);
    expect(wrong?.unverifiedCount).toBe(0);
    expect(wrong?.badCalculations).toBe(1);
    expect(wrong?.items[0]).toMatchObject({
      kind: "bad_calculation",
      raw: "28,00,000",
      reason: "Calculation doesn't add up: we get 2,812,500",
    });
  });

  it("AC5, AC6, AC7, AC16: normalizes Indian/Intl/Euro numbers, enforces sentence-level citation, skips lists/titles, works in Hindi", () => {
    // AC5: Indian, International, European grouping + comma decimal
    expect(verifyAnswerNumbers("Cost is 28,12,500 and 2.812.500 and 2,5 [1].", SOURCES)).toMatchObject({
      totalNumbers: 3,
      unverifiedCount: 0,
    });

    // AC6: Number in [2] only, but sentence cites [1]
    const wrongCite = verifyAnswerNumbers("Unit rate is ₹375 [1].", SOURCES);
    expect(wrongCite?.unverifiedCount).toBe(1);
    expect(wrongCite?.items[0]?.reason).toBe("Not found in cited source [1]");

    // AC7: List numbers 1., 2., citation markers [1][2], title "2026" & section "3" excluded/allowed
    const lists = verifyAnswerNumbers(
      "1. Policy 2026 covers section 3 [1].\n2. Rate is ₹375 [2].",
      SOURCES,
    );
    expect(lists).toMatchObject({ unverifiedCount: 0, badCalculations: 0 });

    // AC16: Hindi answer with Western digits
    const hindi = verifyAnswerNumbers("कर्मचारियों को 15 दिन की वार्षिक छुट्टी मिलती है [1].", SOURCES);
    expect(hindi).toMatchObject({ totalNumbers: 1, unverifiedCount: 0 });

    // AC8: Not-found answer skips check
    const notFound = validateCitations("I couldn't find this in your documents.", []);
    expect(notFound.status).toBe("NOT_FOUND");
    expect(notFound.verification).toBeNull();
  });

  it("FR6 & AC11: extracts supporting sentence or table row with header, and returns null when unconfident", () => {
    const tableChunk = [
      "## Entitlements",
      "| Leave type | Days | Carry forward |",
      "| --- | --- | --- |",
      "| Annual leave | 18 | Up to 5 days |",
      "| Sick leave | 10 | No |",
    ].join("\n");

    const tableMatch = extractSupportingText(
      "Employees receive 10 days of sick leave [1].",
      1,
      tableChunk,
    );
    expect(tableMatch).toBe(
      "| Leave type | Days | Carry forward |\n| --- | --- | --- |\n| Sick leave | 10 | No |",
    );

    const proseChunk =
      "Company founded in 2010. Employees receive 15 days of annual leave each year. Offices close on holidays.";
    const proseMatch = extractSupportingText("Staff get 15 days of annual leave [1].", 1, proseChunk);
    expect(proseMatch).toBe("Employees receive 15 days of annual leave each year.");

    const noMatch = extractSupportingText("Totally unrelated giraffe topic [1].", 1, proseChunk);
    expect(noMatch).toBeNull();
  });

  it("§7 Catch Rate: flags 10 out of 10 seeded wrong-number / wrong-math answers (100%)", () => {
    const seededWrongAnswers = [
      "Employees receive 14 days of annual leave [1].",
      "Employees receive 16 days of annual leave [1].",
      "Seats cost 2,812,501 total [1].",
      "The limit is 2.6 days [1].",
      "CloudDesk costs ₹376 per seat [2].",
      "Travel cap is $6,000 [2].",
      "Discount is 25% [2].",
      "Policy 2025 allows 15 days [1].",
      "7,500 [1] + 2.5 [1] = 7,505",
      "7,500 [1] - 15 [1] = 7,400",
    ];

    let caught = 0;
    for (const ans of seededWrongAnswers) {
      const res = verifyAnswerNumbers(ans, SOURCES);
      if (res && (res.unverifiedCount > 0 || res.badCalculations > 0)) {
        caught += 1;
      }
    }
    expect(caught).toBe(10);
  });

  it("AC13 & FR8: persists verification + supportingText, and scrubs both completely on document deletion", async () => {
    const user = await signupUser("f2-delete@example.com");

    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("# Leave Policy\n\nAnnual leave is 15 days per year.", "utf8"),
        "policy.md",
      );
    const docId = upload.body.id as string;
    const versionId = upload.body.latestVersion.id as string;
    await runIngestionPipeline(versionId);

    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});

    const askRes = await request(app)
      .post(`/api/conversations/${conv.body.id}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "How many annual leave days?" });
    expect(askRes.status).toBe(200);

    const beforeMsgs = await request(app)
      .get(`/api/conversations/${conv.body.id}/messages`)
      .set("Cookie", user.cookies);
    const assistantBefore = beforeMsgs.body.messages.find(
      (m: { role: string }) => m.role === "ASSISTANT",
    );
    expect(assistantBefore.verification).toMatchObject({
      totalNumbers: 1,
      unverifiedCount: 0,
      badCalculations: 0,
    });
    expect(assistantBefore.citations[0].supportingText).toBe(
      "Annual leave is 15 days per year.",
    );

    // Delete document -> must scrub supportingText & clear verification
    const delRes = await request(app)
      .delete(`/api/documents/${docId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(delRes.status).toBe(204);

    const dbRow = await prisma.message.findUnique({
      where: { id: assistantBefore.id },
      select: {
        status: true,
        verification: true,
        citations: { select: { supportingText: true, quote: true, sourceDeleted: true } },
      },
    });
    expect(dbRow?.status).toBe("REDACTED");
    expect(dbRow?.verification).toBeNull();
    expect(dbRow?.citations[0]?.supportingText).toBeNull();
    expect(dbRow?.citations[0]?.quote).toBeNull();
    expect(dbRow?.citations[0]?.sourceDeleted).toBe(true);
    expect(Prisma.DbNull).toBeDefined();
  });

  it("Scenario 4 bugfix: handles Rs./₹ abbreviations, bold/hyphenated math, supportingText, and deduplicates [1][1]", () => {
    const handbookSources: VerificationSourceInput[] = [
      {
        markerId: 1,
        documentTitle: "Acme-Employee-Handbook",
        sectionPath: "Travel Expenses",
        content:
          "Employees have a daily meal allowance of Rs. 1,200 and a nightly hotel cap of Rs. 4,500.",
      },
      {
        markerId: 2,
        documentTitle: "Policy Addendum",
        sectionPath: "Limits",
        content: "Incidentals limit is ₹500.",
      },
    ];

    const citationSources = handbookSources.map((s, idx) => ({
      markerId: s.markerId,
      documentId: `doc-${idx + 1}`,
      versionId: `ver-${idx + 1}`,
      chunkId: `chunk-${idx + 1}`,
      documentTitle: s.documentTitle,
      versionNumber: 1,
      pageStart: 3,
      pageEnd: 3,
      sectionPath: s.sectionPath,
      content: s.content,
    }));

    const validatedRs = validateCitations(
      "Rs. 1,200 + Rs. 4,500 = Rs. 5,700 [1][1].",
      citationSources,
    );
    expect(validatedRs.content).toBe("Rs. 1,200 + Rs. 4,500 = Rs. 5,700 [1].");
    expect(validatedRs.verification).toEqual({
      totalNumbers: 3,
      unverifiedCount: 0,
      badCalculations: 0,
      items: [],
    });
    expect(validatedRs.markers[0]?.supportingText).toBe(
      "Employees have a daily meal allowance of Rs. 1,200 and a nightly hotel cap of Rs. 4,500.",
    );

    for (const validExpr of [
      "Rs.1,200 + Rs.4,500 = Rs.5,700 [1].",
      "₹1,200 + ₹4,500 = ₹5,700 [1].",
      "₹ 1,200 + ₹ 4,500 = ₹ 5,700 [1].",
      "**Rs. 1,200** + **Rs. 4,500** = **Rs. 5,700** [1].",
      "Rs. 1,200 per-day + Rs. 4,500 = Rs. 5,700 [1].",
      "Total = Rs. 1,200 + Rs. 4,500 = Rs. 5,700 [1].",
    ]) {
      expect(verifyAnswerNumbers(validExpr, handbookSources)).toEqual({
        totalNumbers: 3,
        unverifiedCount: 0,
        badCalculations: 0,
        items: [],
      });
    }

    const badRsMath = verifyAnswerNumbers("Rs. 1,200 + Rs. 4,500 = Rs. 6,000 [1].", handbookSources);
    expect(badRsMath?.unverifiedCount).toBe(0);
    expect(badRsMath?.badCalculations).toBe(1);
    expect(badRsMath?.items[0]).toMatchObject({
      kind: "bad_calculation",
      raw: "6,000",
      reason: "Calculation doesn't add up: we get 5,700",
    });

    const spacedDup = validateCitations("Daily cap is Rs. 1,200 [1] [1].", citationSources);
    expect(spacedDup.content).toBe("Daily cap is Rs. 1,200 [1].");

    const multiCluster = validateCitations(
      "Meals Rs. 1,200 and incidentals ₹500 total [1][2][1].",
      citationSources,
    );
    expect(multiCluster.content).toBe("Meals Rs. 1,200 and incidentals ₹500 total [1][2].");
  });
});
