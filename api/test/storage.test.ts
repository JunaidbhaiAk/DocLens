import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    embedQuery: vi.fn(),
    l2Normalize: (vec: number[]) => vec,
  };
});
vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(),
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import * as documentList from "../src/documents/documentList.js";
import { createDocument } from "../src/documents/documents.service.js";
import { env } from "../src/env.js";
import { sweepOrphanFiles } from "../src/ingestion/cleanup.js";
import { prisma } from "../src/lib/prisma.js";
import { s3 } from "../src/lib/s3.js";
import {
  listStoredFiles,
  MissingFileError,
  openStoredFile,
  readStoredFile,
  removeFileIfExists,
  removeFiles,
  removeUserFiles,
  saveUploadedFile,
  statStoredFile,
} from "../src/lib/storage.js";
import {
  isStored,
  markVersionScanned,
  resetDb,
  signupUser,
  processVersion,
  versionJob,
  queueVersionJob,
} from "./helpers.js";

const LATER = () => Date.now() + 2 * 60 * 60 * 1000;

async function tempFile(content: string): Promise<string> {
  const path = join(tmpdir(), `doclens-test-${randomUUID()}`);
  await writeFile(path, content);
  return path;
}

async function put(userId: string, versionId: string, content = "bytes"): Promise<string> {
  const path = await tempFile(content);
  const key = await saveUploadedFile(path, userId, versionId);
  await unlink(path);
  return key;
}

async function createRow(userId: string, versionId: string): Promise<void> {
  await prisma.document.create({
    data: {
      userId,
      title: "row",
      versions: {
        create: {
          id: versionId,
          userId,
          versionNumber: 1,
          status: "QUEUED",
          storageKey: `${userId}/${versionId}`,
          mimeType: "text/plain",
          sizeBytes: 5,
          sha256: "0",
        },
      },
    },
  });
}

async function upload(cookies: string[]) {
  const res = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", cookies)
    .attach("file", Buffer.from("The notice period is two months.", "utf8"), "notice.txt");
  return { docId: res.body.id as string, versionId: res.body.latestVersion.id as string };
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

describe("storage", () => {
  it("saves, reads, stats and ranges an object, and leaves the source file alone", async () => {
    const [userId, versionId] = [randomUUID(), randomUUID()];
    const path = await tempFile("0123456789");
    const key = await saveUploadedFile(path, userId, versionId);

    expect(key).toBe(`${userId}/${versionId}`);
    expect(existsSync(path)).toBe(true);
    await unlink(path);
    expect((await readStoredFile(key)).toString()).toBe("0123456789");
    expect((await statStoredFile(key)).size).toBe(10);
    expect((await statStoredFile(key)).etag).toMatch(/^".+"$/);

    const part = await openStoredFile(key, { start: 2, end: 4 });
    const chunks: Buffer[] = [];
    for await (const chunk of part.stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("234");
    expect(part.contentLength).toBe(3);
  });

  it("reports a missing object as MissingFileError and removes without throwing", async () => {
    const key = `${randomUUID()}/${randomUUID()}`;
    await expect(readStoredFile(key)).rejects.toBeInstanceOf(MissingFileError);
    await expect(statStoredFile(key)).rejects.toBeInstanceOf(MissingFileError);
    await expect(openStoredFile(key)).rejects.toBeInstanceOf(MissingFileError);
    expect(await removeFileIfExists(key)).toBe(true);
  });

  it("refuses keys that are not {uuid}/{uuid}", async () => {
    for (const key of ["../etc/passwd", `${randomUUID()}/../x`, randomUUID(), "a/b"]) {
      await expect(readStoredFile(key)).rejects.toThrow("Invalid storage key");
      expect(await removeFileIfExists(key)).toBe(false);
    }
    await expect(saveUploadedFile("unused", "..", randomUUID())).rejects.toThrow(
      "Invalid storage key",
    );
  });

  it("lists and removes past the first page, and only that user's objects", async () => {
    const [userId, otherId] = [randomUUID(), randomUUID()];
    const path = await tempFile("x");
    for (let done = 0; done < 1005; done += 67) {
      await Promise.all(
        Array.from({ length: Math.min(67, 1005 - done) }, () =>
          saveUploadedFile(path, userId, randomUUID()),
        ),
      );
    }
    const kept = await saveUploadedFile(path, otherId, randomUUID());
    await unlink(path);

    let count = 0;
    for await (const item of listStoredFiles()) if (item.key) count++;
    expect(count).toBe(1006);

    await removeUserFiles(userId);
    const left: string[] = [];
    for await (const item of listStoredFiles()) left.push(item.key);
    expect(left).toEqual([kept]);
  }, 120_000);
});

describe("removing many files", () => {
  // One request per file would make a big delete wait once per file while storage is down.
  it("uses one request for all keys and skips invalid ones", async () => {
    const userId = randomUUID();
    const path = await tempFile("content");
    const keys = await Promise.all(
      Array.from({ length: 5 }, () => saveUploadedFile(path, userId, randomUUID())),
    );
    const kept = await saveUploadedFile(path, userId, randomUUID());
    await unlink(path);

    const send = vi.spyOn(s3, "send");
    await removeFiles([...keys, "../escape"]);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockRestore();

    for (const key of keys) {
      await expect(statStoredFile(key)).rejects.toBeInstanceOf(MissingFileError);
    }
    expect((await statStoredFile(kept)).size).toBe(7);
  });

  it("sends nothing for an empty list", async () => {
    const send = vi.spyOn(s3, "send");
    await removeFiles([]);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });
});

describe("upload", () => {
  it("removes the object and the temp file when the database write fails", async () => {
    const userId = randomUUID(); // no such user: the insert breaks its foreign key
    const path = await tempFile("some text");
    const file = { path, originalname: "a.txt" } as Express.Multer.File;

    await expect(createDocument(userId, file)).rejects.toThrow();

    expect(await isStored(userId)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });
});

describe("orphan sweep", () => {
  it("removes only unreferenced objects older than an hour", async () => {
    const user = await signupUser("sweep@example.com");
    const [orphanId, rowId] = [randomUUID(), randomUUID()];
    await put(user.id, orphanId);
    await put(user.id, rowId);
    await createRow(user.id, rowId);

    await sweepOrphanFiles();
    expect(await isStored(user.id, orphanId)).toBe(true);

    await sweepOrphanFiles(LATER());
    expect(await isStored(user.id, orphanId)).toBe(false);
    expect(await isStored(user.id, rowId)).toBe(true);
  });

  it("keeps files saved between the bucket listing and the database read", async () => {
    const user = await signupUser("race@example.com");
    const [lateRowId, lateSaveId] = [randomUUID(), randomUUID()];
    await put(user.id, lateRowId);
    const real = prisma.documentVersion.findMany.bind(prisma.documentVersion);
    const spy = vi.spyOn(prisma.documentVersion, "findMany").mockImplementationOnce((async (
      args: Parameters<typeof real>[0],
    ) => {
      await createRow(user.id, lateRowId); // listed already, row lands before the read
      const rows = await real(args);
      await put(user.id, lateSaveId); // saved after the read: must not be in the listing
      return rows;
    }) as unknown as typeof real);

    await sweepOrphanFiles(LATER());
    spy.mockRestore();

    expect(await isStored(user.id, lateRowId)).toBe(true);
    expect(await isStored(user.id, lateSaveId)).toBe(true);
  });
});

describe("ingestion without its file", () => {
  it("fails at once with PARSE_FAILED when the object is gone", async () => {
    const user = await signupUser("gone@example.com");
    const { versionId } = await upload(user.cookies);
    await removeFileIfExists(`${user.id}/${versionId}`);

    await processVersion(versionId);

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "FAILED", errorCode: "PARSE_FAILED" });
    expect(await versionJob(versionId)).toMatchObject({ status: "FAILED", attempts: 1 });
  });
});

describe.each([
  ["unreachable", "S3_ENDPOINT", "http://127.0.0.1:1"],
  ["refusing the credentials", "S3_SECRET_ACCESS_KEY", "wrong-secret"],
])("storage %s", (_name, variable, value) => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function brokenModules() {
    vi.stubEnv(variable, value);
    vi.resetModules();
    return {
      app: (await import("../src/app.js")).app,
      storage: await import("../src/lib/storage.js"),
      cleanup: await import("../src/ingestion/cleanup.js"),
      jobRunner: await import("../src/jobs/jobRunner.js"),
      prisma: (await import("../src/lib/prisma.js")).prisma,
    };
  }

  it("answers 503, retries ingestion later, and never blocks deletion or startup", async () => {
    const user = await signupUser("outage@example.com", "password-12345");
    const { docId, versionId } = await upload(user.cookies);
    await markVersionScanned(versionId);
    const broken = await brokenModules();
    const unavailable = { statusCode: 503, code: "STORAGE_UNAVAILABLE" };

    await expect(broken.storage.readStoredFile(`${user.id}/${versionId}`)).rejects.toMatchObject(
      unavailable,
    );

    const post = await request(broken.app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("more text", "utf8"), "more.txt");
    expect(post.status).toBe(503);
    expect(post.body.error.code).toBe("STORAGE_UNAVAILABLE");
    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(1);

    const get = await request(broken.app)
      .get(`/api/documents/${docId}/versions/${versionId}/file`)
      .set("Cookie", user.cookies);
    expect(get.status).toBe(503);
    expect(get.headers["cache-control"] ?? "").not.toContain("immutable");

    await broken.jobRunner.runJob(await queueVersionJob(versionId));
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "QUEUED", errorCode: null });
    // Our own outage uses up no attempt.
    const job = await versionJob(versionId);
    expect(job).toMatchObject({ status: "QUEUED", attempts: 0 });
    expect(job.waitingSince).not.toBeNull();
    expect(version.runAfter).not.toBeNull();

    await expect(broken.cleanup.runWorkerStartup()).resolves.toBeUndefined();

    const del = await request(broken.app)
      .delete("/api/auth/account")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ password: "password-12345" });
    expect(del.status).toBe(204);
    await broken.prisma.$disconnect();
  }, 90_000);
});

describe("upload whose answer fails after it was saved", () => {
  it("keeps the file of the document that now exists", async () => {
    await resetDb();
    const user = await signupUser("late-failure@example.com");
    const spy = vi.spyOn(documentList, "toSingleDocumentListDto").mockRejectedValue(new Error("Lost connection"));
    const upload = (path: string, text: string) =>
      request(app)
        .post(path)
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .attach("file", Buffer.from(text), "note.txt");

    expect((await upload("/api/documents", "First text.")).status).toBe(500);
    const first = await prisma.documentVersion.findFirstOrThrow({ where: { userId: user.id } });
    expect(await isStored(user.id, first.id)).toBe(true);

    await processVersion(first.id);
    expect((await upload(`/api/documents/${first.documentId}/versions`, "Second text.")).status).toBe(500);
    const second = await prisma.documentVersion.findFirstOrThrow({
      where: { userId: user.id, versionNumber: 2 },
    });
    expect(await isStored(user.id, second.id)).toBe(true);
    spy.mockRestore();
  });
});
