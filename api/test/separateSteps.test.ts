import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({
  embed: vi.fn(),
  overview: vi.fn(),
  watchOuts: vi.fn(),
  changes: vi.fn(),
  transcribe: vi.fn(),
}));

vi.mock("../src/lib/embeddings.js", () => ({
  embedDocuments: ai.embed,
  embedQuery: vi.fn(async () => ({ column: "embedding", vector: [1, ...new Array<number>(1535).fill(0)] })),
}));
vi.mock("../src/lib/llm.js", () => ({
  generateOverview: ai.overview,
  extractWatchOuts: ai.watchOuts,
  summarizeVersionChanges: ai.changes,
  transcribePage: ai.transcribe,
  extractKeyDates: vi.fn(async () => []),
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    onToken("The notice period is 30 days [1].");
    return "The notice period is 30 days [1].";
  }),
  isDailyQuotaError: vi.fn(() => false),
}));
vi.mock("../src/lib/storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/storage.js")>();
  return { ...actual, readStoredFile: vi.fn(actual.readStoredFile) };
});

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { loadParsedText, sweepParsedText } from "../src/ingestion/parsedText.js";
import { AppError } from "../src/lib/errors.js";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { readStoredFile } from "../src/lib/storage.js";
import { processVersion, resetDb, runExtras, runJobNow, signupUser } from "./helpers.js";

type User = Awaited<ReturnType<typeof signupUser>>;

const TEXT = "The notice period is 30 days.";
const outage = () => new AppError(503, "AI_UNAVAILABLE", "down");
const scanned = { text: "Scanned: the notice period is 30 days.", provider: "gemini" };

async function blankPdf(pageCount: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) pdf.addPage([595, 842]);
  return Buffer.from(await pdf.save());
}

async function upload(user: User, file: Buffer = Buffer.from(TEXT), name = "policy.md", documentId?: string) {
  const res = await request(app)
    .post(documentId ? `/api/documents/${documentId}/versions` : "/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", file, name);
  expect(res.status).toBe(201);
  return { documentId: res.body.id as string, versionId: res.body.latestVersion.id as string };
}

const get = (user: User, url: string) => request(app).get(url).set("Cookie", user.cookies);
const post = (user: User, url: string) =>
  request(app).post(url).set("Origin", env.WEB_ORIGIN).set("Cookie", user.cookies);
const jobOf = (versionId: string, type: "OVERVIEW" | "CHANGE_SUMMARY" | "PROCESS_VERSION") =>
  prisma.job.findFirstOrThrow({ where: { targetId: versionId, type }, orderBy: { createdAt: "desc" } });
const savedTexts = (versionId: string) => prisma.parsedText.count({ where: { versionId } });

describe("separate steps after READY", () => {
  let user: User;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    vi.mocked(readStoredFile).mockClear();
    ai.embed.mockReset().mockImplementation(async (texts: string[]) => ({
      primary: texts.map(() => [1, ...new Array<number>(1535).fill(0)]),
      alt: texts.map(() => [1, ...new Array<number>(2047).fill(0)]),
    }));
    ai.overview.mockReset().mockResolvedValue({
      summary: "Notice period.",
      keyTopics: ["Notice"],
      suggestedQuestions: ["How long is the notice period?"],
    });
    ai.watchOuts.mockReset().mockResolvedValue([]);
    ai.changes.mockReset().mockResolvedValue([]);
    ai.transcribe.mockReset().mockResolvedValue(scanned);
    user = await signupUser("steps@example.com");
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("is READY and answers questions before the summary is written", async () => {
    const { documentId, versionId } = await upload(user);
    await processVersion(versionId);

    expect(ai.overview).not.toHaveBeenCalled();
    expect(ai.watchOuts).not.toHaveBeenCalled();
    const detail = await get(user, `/api/documents/${documentId}`);
    expect(detail.body.versions[0]).toMatchObject({ status: "READY", overview: null });
    expect(detail.body.overviewJob.status).toBe("QUEUED");
    expect((await get(user, "/api/documents")).body.documents[0].preparing).toBe(true);
    expect((await get(user, "/api/workspace/tree")).body.rootDocuments[0].preparing).toBe(true);

    const chat = await post(user, "/api/conversations").send({ scopeDocumentIds: [documentId] });
    const answer = await post(user, `/api/conversations/${chat.body.id}/messages`).send({
      question: "What is the notice period?",
    });
    expect(answer.text).toContain("30 days");

    await runExtras(versionId);
    expect((await get(user, "/api/documents")).body.documents[0].preparing).toBe(false);
  });

  it("a summary that fails three times leaves the document usable, and can be asked for again", async () => {
    const { documentId, versionId } = await upload(user);
    await processVersion(versionId);
    ai.overview.mockRejectedValueOnce(outage()).mockRejectedValueOnce(outage()).mockRejectedValueOnce(outage());

    await runExtras(versionId);
    const { id } = await jobOf(versionId, "OVERVIEW");
    await runJobNow(id);
    await runJobNow(id);

    const failed = await get(user, `/api/documents/${documentId}`);
    expect(failed.body.overviewJob).toMatchObject({ status: "FAILED", attempts: 3 });
    expect(failed.body.versions[0]).toMatchObject({ status: "READY", overview: null, errorCode: null });
    expect(failed.body.versions[0].watchOuts.status).toBe("READY");

    const again = await post(user, `/api/documents/${documentId}/overview`);
    expect(again.status).toBe(202);
    await runJobNow(again.body.id as string);
    const fixed = await get(user, `/api/documents/${documentId}`);
    expect(fixed.body.versions[0].overview.summary).toBe("Notice period.");
  });

  it("refuses another user's document and a document that is not ready", async () => {
    const { documentId } = await upload(user);
    const other = await signupUser("other@example.com");

    expect((await post(other, `/api/documents/${documentId}/overview`)).status).toBe(404);
    const early = await post(user, `/api/documents/${documentId}/overview`);
    expect(early.status).toBe(400);
    expect(early.body.error.code).toBe("VERSION_NOT_READY");
  });

  it("a retry after an embedding failure reads neither the file nor the scans again", async () => {
    const { versionId } = await upload(user, await blankPdf(1), "scan.pdf");
    ai.embed.mockRejectedValueOnce(new Error("Embedding outage"));
    await processVersion(versionId);
    await processVersion(versionId);

    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status).toBe("READY");
    expect(readStoredFile).toHaveBeenCalledTimes(1);
    expect(ai.transcribe).toHaveBeenCalledTimes(1);
  });

  it("a retry sends only the scanned page that was not read", async () => {
    const { versionId } = await upload(user, await blankPdf(2), "scan.pdf");
    ai.transcribe.mockResolvedValueOnce(scanned).mockRejectedValueOnce(outage());
    await processVersion(versionId);

    const partial = await loadParsedText(user.id, versionId);
    expect(partial).toMatchObject({ complete: false, document: { pages: [{ markdown: scanned.text }] } });
    await processVersion(versionId);

    expect(ai.transcribe).toHaveBeenCalledTimes(3);
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.status).toBe("READY");
    expect(version.parseStats).toMatchObject({ visionPages: [1, 2], visionProviders: { gemini: 2 } });
  });

  it("treats saved text that no longer matches its shape as absent", async () => {
    const { versionId } = await upload(user);
    await processVersion(versionId);
    await prisma.parsedText.update({ where: { versionId }, data: { pages: "broken" } });

    expect(await loadParsedText(user.id, versionId)).toBeNull();
  });

  it("a comparison that keeps failing ends UNAVAILABLE and Try again finishes it", async () => {
    const v1 = await upload(user);
    await processVersion(v1.versionId);
    const v2 = await upload(user, Buffer.from("The notice period is 60 days."), "v2.md", v1.documentId);
    await processVersion(v2.versionId);
    const changesUrl = `/api/documents/${v1.documentId}/versions/${v2.versionId}/changes`;
    expect((await get(user, changesUrl)).body.summary.status).toBe("PENDING");

    ai.changes.mockRejectedValueOnce(outage()).mockRejectedValueOnce(outage()).mockRejectedValueOnce(outage());
    const { id } = await jobOf(v2.versionId, "CHANGE_SUMMARY");
    await runJobNow(id);
    expect((await get(user, changesUrl)).body.summary.status).toBe("PENDING");
    await runJobNow(id);
    await runJobNow(id);
    expect((await get(user, changesUrl)).body.summary.status).toBe("UNAVAILABLE");

    const retry = await post(user, `${changesUrl}/retry`);
    expect(retry.status).toBe(202);
    await runJobNow(retry.body.id as string);
    const done = await get(user, changesUrl);
    expect(done.body.summary.status).toBe("READY");
    expect(done.body.summary.totalChanges).toBeGreaterThan(0);
  });

  it("makes no AI call for a version replaced before its extra jobs ran", async () => {
    const v1 = await upload(user);
    await processVersion(v1.versionId);
    const v2 = await upload(user, Buffer.from("The notice period is 60 days."), "v2.md", v1.documentId);
    await processVersion(v2.versionId);

    await runExtras(v1.versionId);

    expect(ai.overview).not.toHaveBeenCalled();
    expect(ai.watchOuts).not.toHaveBeenCalled();
    expect((await jobOf(v1.versionId, "OVERVIEW")).status).toBe("COMPLETED");
  });

  it("keeps the saved text while a job waits, then sweeps it", async () => {
    const { versionId } = await upload(user);
    await processVersion(versionId);

    await sweepParsedText();
    expect(await savedTexts(versionId)).toBe(1);
    await runExtras(versionId);
    await sweepParsedText();
    expect(await savedTexts(versionId)).toBe(0);
  });

  it("sweeps saved text after seven days even with a job still waiting", async () => {
    const { versionId } = await upload(user);
    await processVersion(versionId);
    await prisma.parsedText.update({
      where: { versionId },
      data: { createdAt: new Date(Date.now() - 8 * 24 * 3_600_000) },
    });

    await sweepParsedText();
    expect(await savedTexts(versionId)).toBe(0);
  });

  it("deleting the document or the account leaves no saved text", async () => {
    const first = await upload(user);
    await processVersion(first.versionId);
    await request(app)
      .delete(`/api/documents/${first.documentId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .expect(204);
    expect(await prisma.parsedText.count()).toBe(0);

    const second = await upload(user);
    await processVersion(second.versionId);
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.parsedText.count()).toBe(0);
  });

  it("logs no document text", async () => {
    const spies = (["info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(logger, level));
    const { versionId } = await upload(user, await blankPdf(2), "scan.pdf");
    ai.transcribe.mockResolvedValueOnce(scanned).mockRejectedValueOnce(outage());
    await processVersion(versionId);
    ai.overview.mockRejectedValueOnce(outage());
    await processVersion(versionId);
    await runExtras(versionId);

    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain(versionId);
    expect(logged).not.toContain("notice period");
    spies.forEach((spy) => spy.mockRestore());
  });
});
