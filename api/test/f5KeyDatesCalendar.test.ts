// The calendar route with the real builder; f5KeyDates.test.ts replaces it with a fake.
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockExtractKeyDates } = vi.hoisted(() => ({
  mockExtractKeyDates: vi.fn(async (_input: { title: string; body: string }) => [] as unknown[]),
}));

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
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  extractKeyDates: mockExtractKeyDates,
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { executeJob } from "../src/jobs/jobQueue.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

type User = Awaited<ReturnType<typeof signupUser>>;

const dayFromToday = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Upload one document holding these sentences and run its key dates scan. */
async function scanDocument(user: User, items: Array<{ title: string; quote: string; dateText: string; date: string | null }>) {
  mockExtractKeyDates.mockResolvedValueOnce(items.map((item) => ({ type: "EXPIRY", ...item })));
  const res = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", Buffer.from(items.map((item) => item.quote).join("\n\n"), "utf8"), "policy.md");
  expect(res.status).toBe(201);
  const versionId = res.body.latestVersion.id as string;
  await runIngestionPipeline(versionId);
  const job = await prisma.job.findFirstOrThrow({ where: { type: "KEY_DATES", targetId: versionId } });
  await executeJob(job.id);
}

const dated = (title: string, day: string) => ({
  title,
  quote: `Confidential clause ${title}: cover ends on ${day}.`,
  dateText: day,
  date: day,
});

describe("F5 calendar file through the route", () => {
  beforeEach(async () => {
    await resetDb();
    mockExtractKeyDates.mockReset();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("holds the user's exact dates from today on, and no quote", async () => {
    const userA = await signupUser("f5-ics-a@example.com");
    const userB = await signupUser("f5-ics-b@example.com");
    const today = dayFromToday(0);
    const future = dayFromToday(30);
    await scanDocument(userA, [
      dated("Alpha", today),
      dated("Bravo", future),
      dated("Charlie", dayFromToday(-30)),
      {
        title: "Delta",
        quote: "Confidential clause Delta: claims close 60 days before expiry.",
        dateText: "60 days before expiry",
        date: null,
      },
    ]);
    await scanDocument(userB, [dated("Echo", dayFromToday(10))]);

    const res = await request(app).get(`/api/dates/calendar.ics?from=${today}`).set("Cookie", userA.cookies);

    expect(res.status).toBe(200);
    const text = res.text.replace(/\r\n /g, "");
    expect(text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect([...text.matchAll(/^DTSTART;VALUE=DATE:(\d{8})\r$/gm)].map((m) => m[1])).toEqual(
      [today, future].map((day) => day.replaceAll("-", "")),
    );
    expect([...text.matchAll(/^SUMMARY:(.*)\r$/gm)].map((m) => m[1])).toEqual(["Alpha", "Bravo"]);
    expect(text).toContain("Document: policy\\nPage: 1");
    for (const hidden of ["Confidential", "cover ends", "Charlie", "Delta", "Echo"]) {
      expect(text).not.toContain(hidden);
    }
  });
});
