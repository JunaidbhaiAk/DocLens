import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { withIngestionLlmSlot } from "../src/lib/geminiClient.js";
import { isRetryableProviderError } from "../src/lib/llm.js";
import { readStoredFile } from "../src/lib/storage.js";
import { isStored, markVersionScanned, resetDb, signupUser } from "./helpers.js";

function buildStoredZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf = Buffer.from(entry.content, "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, dataBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const MINIMAL_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
const MINIMAL_DOCX = buildStoredZip([
  {
    name: "[Content_Types].xml",
    content:
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  },
  { name: "word/document.xml", content: "<w:document></w:document>" },
]);
const PLAIN_ZIP = buildStoredZip([{ name: "hello.txt", content: "not a docx" }]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

describe("Upload & Documents API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("uploads valid PDF, DOCX, TXT, and MD files and stores them under {userId}/{versionId}", async () => {
    const user = await signupUser("alice@example.com");

    const pdfRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", MINIMAL_PDF, "report.pdf");

    expect(pdfRes.status).toBe(201);
    expect(pdfRes.body.title).toBe("report");
    expect(pdfRes.body.latestVersion.status).toBe("QUEUED");
    expect(pdfRes.body.latestVersion.versionNumber).toBe(1);

    const storageKey = `${user.id}/${pdfRes.body.latestVersion.id as string}`;
    expect(await readStoredFile(storageKey)).toEqual(MINIMAL_PDF);

    const docxRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", MINIMAL_DOCX, "notes.docx");
    expect(docxRes.status).toBe(201);

    const txtRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Hello plain text", "utf8"), "readme.txt");
    expect(txtRes.status).toBe(201);

    const mdRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("# Title\n\nBody", "utf8"), "guide.md");
    expect(mdRes.status).toBe(201);

    const listRes = await request(app).get("/api/documents").set("Cookie", user.cookies);
    expect(listRes.status).toBe(200);
    expect(listRes.body.documents).toHaveLength(4);
  });

  it("rejects empty files, magic-byte mismatches, invalid UTF-8, and unsupported types", async () => {
    const user = await signupUser("bob@example.com");

    const emptyRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.alloc(0), "empty.pdf");
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.error.code).toBe("EMPTY_FILE");

    const fakePdfRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", PNG_MAGIC, "image-renamed.pdf");
    expect(fakePdfRes.status).toBe(400);
    expect(fakePdfRes.body.error.code).toBe("UNSUPPORTED_TYPE");

    const fakeDocxRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", PLAIN_ZIP, "plain.docx");
    expect(fakeDocxRes.status).toBe(400);
    expect(fakeDocxRes.body.error.code).toBe("UNSUPPORTED_TYPE");

    const badUtf8Res = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from([0xff, 0xfe, 0xfd]), "corrupt.txt");
    expect(badUtf8Res.status).toBe(400);
    expect(badUtf8Res.body.error.code).toBe("UNSUPPORTED_TYPE");

    const exeRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("plain text", "utf8"), "script.sh");
    expect(exeRes.status).toBe(400);
    expect(exeRes.body.error.code).toBe("UNSUPPORTED_TYPE");
  });

  it("rejects files over MAX_FILE_MB with 413 FILE_TOO_LARGE", async () => {
    const user = await signupUser("size@example.com");
    const oversized = Buffer.alloc((env.MAX_FILE_MB + 1) * 1024 * 1024, 0x61);

    const res = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", oversized, "huge.txt");

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("FILE_TOO_LARGE");
  });

  it("rejects new version while one is processing and rejects duplicate current version sha256", async () => {
    const user = await signupUser("ver@example.com");

    const createRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", MINIMAL_PDF, "policy.pdf");
    expect(createRes.status).toBe(201);

    const docId = createRes.body.id as string;
    const v1Id = createRes.body.latestVersion.id as string;

    const processingRes = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("%PDF-1.4\n%%EOF\n"), "policy-v2.pdf");
    expect(processingRes.status).toBe(409);
    expect(processingRes.body.error.code).toBe("VERSION_PROCESSING");

    await prisma.$transaction([
      prisma.documentVersion.update({
        where: { id: v1Id },
        data: { status: "READY", readyAt: new Date() },
      }),
      prisma.document.update({
        where: { id: docId },
        data: { currentVersionId: v1Id },
      }),
    ]);

    const dupRes = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", MINIMAL_PDF, "policy.pdf");
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("DUPLICATE_VERSION");

    const v2Content = Buffer.from("%PDF-1.4\n% updated\n%%EOF\n");
    const v2Res = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", v2Content, "policy-v2.pdf");
    expect(v2Res.status).toBe(201);
    expect(v2Res.body.latestVersion.versionNumber).toBe(2);
    expect(v2Res.body.latestVersion.status).toBe("QUEUED");
  });

  it("returns 404 when another user accesses or uploads a version to someone else's document", async () => {
    const alice = await signupUser("alice2@example.com");
    const bob = await signupUser("bob2@example.com");

    const createRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .attach("file", MINIMAL_PDF, "secret.pdf");

    const docId = createRes.body.id as string;

    const bobVersionRes = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", bob.cookies)
      .attach("file", MINIMAL_PDF, "steal.pdf");
    expect(bobVersionRes.status).toBe(404);
    expect(bobVersionRes.body.error.code).toBe("NOT_FOUND");

    const bobRenameRes = await request(app)
      .patch(`/api/documents/${docId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", bob.cookies)
      .send({ title: "hijacked" });
    expect(bobRenameRes.status).toBe(404);
  });

  it("serves files with immutable cache headers, ETag 304, Range 206, and caps concurrent LLM slots", async () => {
    const user = await signupUser("cache@example.com");
    const uploadRes = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", MINIMAL_PDF, "cached.pdf");
    expect(uploadRes.status).toBe(201);

    const docId = uploadRes.body.id as string;
    const versionId = uploadRes.body.latestVersion.id as string;
    await markVersionScanned(versionId);
    const fileUrl = `/api/documents/${docId}/versions/${versionId}/file`;

    const first = await request(app).get(fileUrl).set("Cookie", user.cookies);
    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toContain("application/pdf");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    expect(first.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(first.headers["etag"]).toBeTruthy();

    const second = await request(app)
      .get(fileUrl)
      .set("Cookie", user.cookies)
      .set("If-None-Match", first.headers["etag"] as string);
    expect(second.status).toBe(304);

    const partial = await request(app)
      .get(fileUrl)
      .set("Cookie", user.cookies)
      .set("Range", "bytes=0-8");
    expect(partial.status).toBe(206);
    expect(partial.headers["content-range"]).toMatch(/^bytes 0-8\/\d+/);

    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        withIngestionLlmSlot(async () => {
          active += 1;
          if (active > peak) peak = active;
          await new Promise((r) => setTimeout(r, 10));
          active -= 1;
        }),
      ),
    );
    expect(peak).toBeLessThanOrEqual(env.LLM_MAX_CONCURRENT);
    expect(peak).toBeGreaterThan(1);
    expect(isRetryableProviderError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableProviderError(new Error("random bug"))).toBe(false);
  });
});
