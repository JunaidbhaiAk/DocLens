import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real storage; only the read-back test swaps one answer, to stand in for a corrupted object.
const readBack = vi.hoisted(() => ({ corrupt: false }));
vi.mock("../src/lib/storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/storage.js")>();
  return {
    ...real,
    readStoredFile: async (key: string) =>
      readBack.corrupt ? Buffer.from("corrupted") : real.readStoredFile(key),
  };
});

import { prisma } from "../src/lib/prisma.js";
import { migrateFiles } from "../src/scripts/migrateFiles.js";
import { isStored, resetDb } from "./helpers.js";

let uploadDir: string;
let userId: string;

/** A version row, plus its file in the old folder unless `content` is null. */
async function oldVersion(content: string | null, recorded = content ?? "lost") {
  const versionId = randomUUID();
  await prisma.document.create({
    data: {
      userId,
      title: "old",
      versions: {
        create: {
          id: versionId,
          userId,
          versionNumber: 1,
          status: "READY",
          storageKey: `${userId}/${versionId}`,
          mimeType: "text/plain",
          sizeBytes: recorded.length,
          sha256: createHash("sha256").update(recorded).digest("hex"),
        },
      },
    },
  });
  if (content !== null) await writeFile(join(uploadDir, userId, versionId), content);
  return versionId;
}

beforeEach(async () => {
  await resetDb();
  readBack.corrupt = false;
  userId = (await prisma.user.create({ data: { email: "m@example.com", passwordHash: "x" } })).id;
  uploadDir = await mkdtemp(join(tmpdir(), "doclens-test-migrate-"));
  await mkdir(join(uploadDir, userId));
});

afterEach(async () => {
  await rm(uploadDir, { recursive: true, force: true });
});

afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

describe("migrateFiles", () => {
  it("copies and verifies each file, leaves the old folder alone, and skips on a second run", async () => {
    const a = await oldVersion("first file");
    const b = await oldVersion("second file");
    const lost = await oldVersion(null);
    await writeFile(join(uploadDir, userId, randomUUID()), "no row");

    const before = (await readdir(join(uploadDir, userId))).sort();
    const first = await migrateFiles(uploadDir);

    expect(first).toEqual({ copied: 2, skipped: 0, missing: 1, failed: [] });
    expect(await isStored(userId, a)).toBe(true);
    expect(await isStored(userId, b)).toBe(true);
    expect(await isStored(userId, lost)).toBe(false);
    expect((await readdir(join(uploadDir, userId))).sort()).toEqual(before);
    expect(await readFile(join(uploadDir, userId, a), "utf8")).toBe("first file");

    expect(await migrateFiles(uploadDir)).toEqual({
      copied: 0,
      skipped: 2,
      missing: 1,
      failed: [],
    });
  });

  it("does not upload a file whose checksum differs from the row", async () => {
    const bad = await oldVersion("changed on disk", "what was uploaded");
    const good = await oldVersion("fine");

    const report = await migrateFiles(uploadDir);

    expect(report.failed).toEqual([bad]);
    expect(report.copied).toBe(1);
    expect(await isStored(userId, bad)).toBe(false);
    expect(await isStored(userId, good)).toBe(true);
  });

  it("removes the object it wrote when the read-back does not match", async () => {
    const id = await oldVersion("good on disk");
    readBack.corrupt = true;

    const report = await migrateFiles(uploadDir);

    expect(report.failed).toEqual([id]);
    expect(await isStored(userId, id)).toBe(false);
  });

  it("walks past one page of rows and accepts an absent folder", async () => {
    for (let i = 0; i < 105; i++) await oldVersion(null);

    const report = await migrateFiles(join(uploadDir, "does-not-exist"));

    expect(report).toEqual({ copied: 0, skipped: 0, missing: 105, failed: [] });
  });

  it("exits 1 when started directly and a file does not match, 0 otherwise", async () => {
    const run = () =>
      promisify(execFile)(process.execPath, ["--import", "tsx", "src/scripts/migrateFiles.ts"], {
        env: { ...process.env, NODE_ENV: "development", UPLOAD_DIR: uploadDir },
      });
    const good = await oldVersion("fine");

    const ok = await run();
    expect(ok.stdout).toContain('"copied":1');
    expect(await isStored(userId, good)).toBe(true);

    await oldVersion("changed", "original");
    await expect(run()).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("did not match their checksum"),
    });
  }, 90_000);
});
