import net, { type AddressInfo } from "node:net";
import JSZip from "jszip";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  parsePdf: vi.fn(),
  parseDocx: vi.fn(),
}));

vi.mock("../src/lib/embeddings.js", () => ({ embedDocuments: mocks.embed, embedQuery: vi.fn() }));
vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(),
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  extractKeyDates: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));
vi.mock("../src/ingestion/parsePdf.js", () => ({ parsePdf: mocks.parsePdf }));
vi.mock("../src/ingestion/parseDocx.js", () => ({ parseDocx: mocks.parseDocx }));
vi.mock("../src/lib/scanner.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/scanner.js")>();
  return { ...real, scanFile: vi.fn(real.scanFile) };
});
vi.mock("../src/lib/storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/storage.js")>();
  return {
    ...real,
    readStoredFile: vi.fn(real.readStoredFile),
    statStoredFile: vi.fn(real.statStoredFile),
    openStoredFile: vi.fn(real.openStoredFile),
    removeFileIfExists: vi.fn(real.removeFileIfExists),
  };
});

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { sweepOrphanFiles } from "../src/ingestion/cleanup.js";
import { FILE_INFECTED_MESSAGE } from "../src/ingestion/scanStep.js";
import { AppError } from "../src/lib/errors.js";
import { prisma } from "../src/lib/prisma.js";
import { scanFile } from "../src/lib/scanner.js";
import {
  openStoredFile,
  readStoredFile,
  removeFileIfExists,
  statStoredFile,
} from "../src/lib/storage.js";
import { type FakeScanner, startFakeScanner, TEST_VIRUS_MARKER } from "./fakeScanner.js";
import { isStored, processVersion, resetDb, runJobNow, signupUser, versionJob } from "./helpers.js";

const PDF_BYTES = Buffer.from("%PDF-1.4\nminimal", "utf8");
const LATER = () => Date.now() + 2 * 60 * 60 * 1000;
const PARSED_CLEAN = {
  pageCount: 1,
  pages: [{ page: 1, markdown: "Clean contract text." }],
  parseStats: { totalPages: 1, visionPages: [], fallbackPages: [], imagePages: [] },
};

async function buildDocxBytes(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file("word/document.xml", "<w:document></w:document>");
  return zip.generateAsync({ type: "nodebuffer" });
}

async function getClosedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function loadScannerForPort(port: number) {
  vi.stubEnv("SCANNER_HOST", "127.0.0.1");
  vi.stubEnv("SCANNER_PORT", String(port));
  vi.resetModules();
  // importActual bypasses the file-level vi.mock so each test exercises the real TCP client.
  const [scannerMod, loggerMod] = await Promise.all([
    vi.importActual<typeof import("../src/lib/scanner.js")>("../src/lib/scanner.js"),
    import("../src/lib/logger.js"),
  ]);
  return { scanFile: scannerMod.scanFile, logger: loggerMod.logger };
}

async function upload(
  cookies: string[],
  content: Buffer,
  name: string,
  documentId?: string,
) {
  const res = await request(app)
    .post(documentId ? `/api/documents/${documentId}/versions` : "/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", cookies)
    .attach("file", content, name);
  expect(res.status).toBe(201);
  return { documentId: res.body.id as string, versionId: res.body.latestVersion.id as string };
}

describe("scanFile protocol client", () => {
  const scanners: FakeScanner[] = [];

  async function launch(options: Parameters<typeof startFakeScanner>[0] = {}) {
    const server = await startFakeScanner(options);
    scanners.push(server);
    return server;
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    while (scanners.length > 0) {
      await scanners.pop()?.close();
    }
  });

  it("returns clean for a clean buffer and infected while logging only the signature", async () => {
    const server = await launch();
    const { scanFile: isolatedScan, logger: isolatedLogger } = await loadScannerForPort(server.port);
    const warnSpy = vi.spyOn(isolatedLogger, "warn");

    expect(await isolatedScan(Buffer.from("safe report", "utf8"))).toBe("clean");

    const infectedPayload = Buffer.from(`secret-body ${TEST_VIRUS_MARKER} trailing`, "utf8");
    expect(await isolatedScan(infectedPayload)).toBe("infected");

    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).toContain("Doclens.Test.Virus");
    expect(logged).not.toContain("secret-body");
    expect(logged).not.toContain(TEST_VIRUS_MARKER);
    warnSpy.mockRestore();
  });

  it("streams large files in 64 KB chunks so they arrive byte for byte", async () => {
    let received: Buffer | undefined;
    const server = await launch({
      onFile: (data) => {
        received = data;
      },
    });
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    const payload = Buffer.alloc(250 * 1024);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = i % 251;
    }
    expect(await isolatedScan(payload)).toBe("clean");
    expect(received).toEqual(payload);
  });

  it("keeps the scanner verdict when clamd replies and closes mid-upload", async () => {
    let repliedEarly = false;
    let sawEof = false;
    const server = await launch({
      earlyReply: true,
      onEarlyReply: () => {
        repliedEarly = true;
      },
      onFile: () => {
        sawEof = true;
      },
    });
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    const prefix = Buffer.from(`${TEST_VIRUS_MARKER}-`);
    const payload = Buffer.concat([prefix, Buffer.alloc(2 * 1024 * 1024, 0x41)]);
    expect(await isolatedScan(payload)).toBe("infected");
    expect(repliedEarly).toBe(true);
    expect(sawEof).toBe(false);
  });

  it("accepts stream: OK when the peer closes cleanly without a trailing NUL byte", async () => {
    const server = await launch({ reply: "stream: OK" });
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    expect(await isolatedScan(Buffer.from("hello", "utf8"))).toBe("clean");
  });

  it.each([
    ["ERROR reply", { reply: "stream: INSTREAM size limit exceeded. ERROR\0" }],
    ["empty reply", { closeEmpty: true }],
    ["unexpected reply", { reply: "UNKNOWN COMMAND\0" }],
  ])("fails closed with 503 on %s", async (_label, options) => {
    const server = await launch(options);
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    await expect(isolatedScan(Buffer.from("data", "utf8"))).rejects.toMatchObject({
      statusCode: 503,
      code: "SCANNER_UNAVAILABLE",
      message: "The virus scanner is unavailable right now.",
    });
  });

  it("fails closed with 503 when the connection is refused", async () => {
    const port = await getClosedPort();
    const { scanFile: isolatedScan } = await loadScannerForPort(port);

    await expect(isolatedScan(Buffer.from("data", "utf8"))).rejects.toMatchObject({
      statusCode: 503,
      code: "SCANNER_UNAVAILABLE",
    });
  });

  it("fails closed with 503 when a silent scanner exceeds the time limit", async () => {
    const server = await launch({ silent: true });
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    await expect(isolatedScan(Buffer.from("data", "utf8"), undefined, 100)).rejects.toMatchObject({
      statusCode: 503,
      code: "SCANNER_UNAVAILABLE",
    });
  });

  it("rejects immediately when pre-aborted and cancels an in-flight scan", async () => {
    const server = await launch({ silent: true });
    const { scanFile: isolatedScan } = await loadScannerForPort(server.port);

    const already = new AbortController();
    already.abort(new Error("stopped early"));
    await expect(isolatedScan(Buffer.from("data", "utf8"), already.signal)).rejects.toThrow(
      "stopped early",
    );

    const live = new AbortController();
    const pending = isolatedScan(Buffer.from("data", "utf8"), live.signal, 5_000);
    setTimeout(() => live.abort(new Error("lease lost")), 50);
    await expect(pending).rejects.toThrow("lease lost");
  });
});

describe("virus scan in ingestion, preview, and cleanup", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    vi.mocked(readStoredFile).mockClear();
    vi.mocked(statStoredFile).mockClear();
    vi.mocked(openStoredFile).mockClear();
    vi.mocked(removeFileIfExists).mockClear();
    const realScan = (
      await vi.importActual<typeof import("../src/lib/scanner.js")>("../src/lib/scanner.js")
    ).scanFile;
    vi.mocked(scanFile).mockReset().mockImplementation(realScan);
    mocks.embed.mockReset().mockImplementation(async (texts: string[]) => ({
      primary: texts.map(() => [1, ...new Array<number>(1535).fill(0)]),
      alt: texts.map(() => [1, ...new Array<number>(2047).fill(0)]),
    }));
    mocks.parsePdf.mockReset().mockResolvedValue(PARSED_CLEAN);
    mocks.parseDocx.mockReset().mockResolvedValue(PARSED_CLEAN);
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("blocks an infected upload, removes its stored file, creates no chunks, and serves 410", async () => {
    const alice = await signupUser("infected@example.com");
    const bob = await signupUser("other@example.com");
    const { documentId, versionId } = await upload(
      alice.cookies,
      Buffer.from(`payload ${TEST_VIRUS_MARKER}`, "utf8"),
      "bad.txt",
    );

    await processVersion(versionId);

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({
      status: "FAILED",
      errorCode: "FILE_INFECTED",
      errorMessage: FILE_INFECTED_MESSAGE,
      scannedAt: null,
    });
    expect(await isStored(alice.id, versionId)).toBe(false);
    expect(await prisma.chunk.count({ where: { versionId } })).toBe(0);
    expect(mocks.embed).not.toHaveBeenCalled();

    const fileUrl = `/api/documents/${documentId}/versions/${versionId}/file`;
    const getRes = await request(app).get(fileUrl).set("Cookie", alice.cookies);
    expect(getRes.status).toBe(410);
    expect(getRes.body.error).toEqual({ code: "FILE_INFECTED", message: FILE_INFECTED_MESSAGE });

    const headRes = await request(app).head(fileUrl).set("Cookie", alice.cookies);
    expect(headRes.status).toBe(410);

    // Owner check still runs before the infected answer.
    expect((await request(app).get(fileUrl).set("Cookie", bob.cookies)).status).toBe(404);
    expect(statStoredFile).not.toHaveBeenCalled();
    expect(openStoredFile).not.toHaveBeenCalled();
  });

  it("keeps the live version usable when a new version is infected", async () => {
    const user = await signupUser("v2-infected@example.com");
    const v1 = await upload(user.cookies, Buffer.from("Safe policy text.", "utf8"), "policy.txt");
    await processVersion(v1.versionId);

    const v2 = await upload(
      user.cookies,
      Buffer.from(`Updated ${TEST_VIRUS_MARKER}`, "utf8"),
      "policy-v2.txt",
      v1.documentId,
    );
    await processVersion(v2.versionId);

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: v1.documentId } });
    expect(doc.currentVersionId).toBe(v1.versionId);
    expect(await prisma.chunk.count({ where: { versionId: v1.versionId } })).toBe(1);
    expect(await isStored(user.id, v1.versionId)).toBe(true);
    expect(await isStored(user.id, v2.versionId)).toBe(false);

    const v2Row = await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2.versionId } });
    expect(v2Row).toMatchObject({ status: "FAILED", errorCode: "FILE_INFECTED" });

    const liveFile = await request(app)
      .get(`/api/documents/${v1.documentId}/versions/${v1.versionId}/file`)
      .set("Cookie", user.cookies);
    expect(liveFile.status).toBe(200);
    expect(liveFile.text).toBe("Safe policy text.");
  });

  it("returns 409 for GET and HEAD before the scan without touching storage", async () => {
    const alice = await signupUser("unscanned@example.com");
    const bob = await signupUser("stranger@example.com");
    const { documentId, versionId } = await upload(
      alice.cookies,
      Buffer.from("Pending review.", "utf8"),
      "pending.txt",
    );
    const fileUrl = `/api/documents/${documentId}/versions/${versionId}/file`;

    const getRes = await request(app).get(fileUrl).set("Cookie", alice.cookies);
    expect(getRes.status).toBe(409);
    expect(getRes.body.error).toEqual({
      code: "FILE_NOT_SCANNED",
      message: "This file is still being checked for viruses. Please try again in a moment.",
    });

    const headRes = await request(app).head(fileUrl).set("Cookie", alice.cookies);
    expect(headRes.status).toBe(409);
    expect(statStoredFile).not.toHaveBeenCalled();
    expect(openStoredFile).not.toHaveBeenCalled();

    // Another user must still receive 404.
    expect((await request(app).get(fileUrl).set("Cookie", bob.cookies)).status).toBe(404);
    expect((await request(app).head(fileUrl).set("Cookie", bob.cookies)).status).toBe(404);
  });

  it("waits without using an attempt or parsing when the scanner is down, then finishes", async () => {
    const user = await signupUser("scanner-down@example.com");
    const { versionId } = await upload(user.cookies, PDF_BYTES, "scan.pdf");
    const job = await versionJob(versionId);
    let sawScanningStage = false;
    vi.mocked(scanFile).mockImplementationOnce(async () => {
      const row = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
      sawScanningStage = row.stage === "scanning";
      throw new AppError(503, "SCANNER_UNAVAILABLE", "The virus scanner is unavailable right now.");
    });

    await runJobNow(job.id);

    expect(sawScanningStage).toBe(true);
    expect(mocks.parsePdf).not.toHaveBeenCalled();
    expect(mocks.embed).not.toHaveBeenCalled();
    const waitingVersion = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: versionId },
    });
    expect(waitingVersion).toMatchObject({ status: "QUEUED", scannedAt: null, errorCode: null });
    expect(waitingVersion.runAfter).not.toBeNull();
    const waitingJob = await versionJob(versionId);
    expect(waitingJob).toMatchObject({ status: "QUEUED", attempts: 0 });
    expect(waitingJob.waitingSince).not.toBeNull();

    await runJobNow(job.id);

    const ready = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(ready.status).toBe("READY");
    expect(ready.scannedAt).not.toBeNull();
    expect(mocks.parsePdf).toHaveBeenCalledTimes(1);
    expect(mocks.parsePdf.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reuses the scanned buffer, passes signal to parseDocx, and skips scanning and downloading on retry", async () => {
    const user = await signupUser("retry-skip@example.com");
    const { versionId } = await upload(user.cookies, await buildDocxBytes(), "notes.docx");
    mocks.embed.mockRejectedValueOnce(new Error("Transient embedding failure"));

    await processVersion(versionId);
    expect(scanFile).toHaveBeenCalledTimes(1);
    expect(readStoredFile).toHaveBeenCalledTimes(1);
    expect(mocks.parseDocx).toHaveBeenCalledTimes(1);
    expect(mocks.parseDocx.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);

    await processVersion(versionId);

    expect(scanFile).toHaveBeenCalledTimes(1);
    expect(readStoredFile).toHaveBeenCalledTimes(1);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status).toBe(
      "READY",
    );
  });

  it("keeps the DB failure when immediate removal fails, and sweep removes infected files only", async () => {
    const user = await signupUser("sweep@example.com");
    const infected = await upload(
      user.cookies,
      Buffer.from(`bad ${TEST_VIRUS_MARKER}`, "utf8"),
      "infected.txt",
    );
    const clean = await upload(user.cookies, Buffer.from("Good file.", "utf8"), "good.txt");
    const otherFailed = await upload(user.cookies, Buffer.from("Other fail.", "utf8"), "other.txt");

    vi.mocked(removeFileIfExists).mockResolvedValueOnce(false);
    await processVersion(infected.versionId);

    // File survived the failed immediate delete, yet the DB version is already FAILED.
    expect(await isStored(user.id, infected.versionId)).toBe(true);
    expect(
      await prisma.documentVersion.findUniqueOrThrow({ where: { id: infected.versionId } }),
    ).toMatchObject({ status: "FAILED", errorCode: "FILE_INFECTED" });

    // errorCode NULL on the good version must NOT be swept; another FAILED code must NOT be swept.
    await prisma.documentVersion.update({
      where: { id: clean.versionId },
      data: { errorCode: null },
    });
    await prisma.documentVersion.update({
      where: { id: otherFailed.versionId },
      data: { status: "FAILED", errorCode: "PARSE_FAILED" },
    });

    await sweepOrphanFiles(LATER());

    expect(await isStored(user.id, infected.versionId)).toBe(false);
    expect(await isStored(user.id, clean.versionId)).toBe(true);
    expect(await isStored(user.id, otherFailed.versionId)).toBe(true);
  });
});
