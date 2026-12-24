import { get, type ClientRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable } from "node:stream";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real client, only recording the streams it hands out so a test can watch them.
const opened = vi.hoisted(() => [] as Readable[]);
vi.mock("../src/lib/storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/storage.js")>();
  return {
    ...real,
    openStoredFile: async (...args: Parameters<typeof real.openStoredFile>) => {
      const result = await real.openStoredFile(...args);
      opened.push(result.stream);
      return result;
    },
  };
});

import { app } from "../src/app.js";
import { parseRange } from "../src/documents/fileResponse.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { removeFileIfExists } from "../src/lib/storage.js";
import { markVersionScanned, resetDb, signupUser } from "./helpers.js";

const SMALL = "0123456789abcdefghij";

async function uploadFile(content: string, email: string) {
  const user = await signupUser(email);
  const res = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", Buffer.from(content, "utf8"), "file.txt");
  const versionId = res.body.latestVersion.id as string;
  await markVersionScanned(versionId);
  return {
    ...user,
    key: `${user.id}/${versionId}`,
    url: `/api/documents/${res.body.id as string}/versions/${versionId}/file`,
  };
}

beforeEach(async () => {
  await resetDb();
  opened.length = 0;
});

afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

describe("parseRange", () => {
  it.each([
    ["bytes=0-3", { start: 0, end: 3 }],
    ["bytes=5-", { start: 5, end: 9 }],
    ["bytes=-4", { start: 6, end: 9 }],
    ["bytes=-99", { start: 0, end: 9 }],
    ["bytes=8-99", { start: 8, end: 9 }],
    ["bytes=10-", "unsatisfiable"],
    ["bytes=-0", "unsatisfiable"],
    ["bytes=4-2", null],
    ["bytes=-", null],
    ["bytes=0-1,3-4", null],
    ["items=0-1", null],
    [undefined, null],
  ])("%s", (header, expected) => {
    expect(parseRange(header, 10)).toEqual(expected);
  });
});

describe("file preview", () => {
  it("sends the whole file with its headers", async () => {
    const file = await uploadFile(SMALL, "full@example.com");
    const res = await request(app).get(file.url).set("Cookie", file.cookies);

    expect(res.status).toBe(200);
    expect(res.text).toBe(SMALL);
    expect(res.headers).toMatchObject({
      "content-length": "20",
      "accept-ranges": "bytes",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    });
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.headers["etag"]).toMatch(/^".+"$/);
  });

  it("serves a single range, refuses an unsatisfiable one and ignores a malformed one", async () => {
    const file = await uploadFile(SMALL, "range@example.com");
    const fetch = (range: string) =>
      request(app).get(file.url).set("Cookie", file.cookies).set("Range", range);

    const part = await fetch("bytes=10-14");
    expect(part.status).toBe(206);
    expect(part.text).toBe("abcde");
    expect(part.headers["content-range"]).toBe("bytes 10-14/20");
    expect(part.headers["content-length"]).toBe("5");

    const suffix = await fetch("bytes=-3");
    expect(suffix.text).toBe("hij");

    const beyond = await fetch("bytes=20-");
    expect(beyond.status).toBe(416);
    expect(beyond.headers["content-range"]).toBe("bytes */20");

    for (const bad of ["bytes=0-1,4-5", "bytes=abc", "bytes=9-2"]) {
      const res = await fetch(bad);
      expect(res.status).toBe(200);
      expect(res.text).toBe(SMALL);
    }
  });

  it("honours If-Range and If-None-Match against the ETag", async () => {
    const file = await uploadFile(SMALL, "etag@example.com");
    const fetch = () => request(app).get(file.url).set("Cookie", file.cookies);
    const etag = (await fetch()).headers["etag"] as string;

    const same = await fetch().set("Range", "bytes=0-1").set("If-Range", etag);
    expect(same.status).toBe(206);
    const stale = await fetch().set("Range", "bytes=0-1").set("If-Range", '"old"');
    expect(stale.status).toBe(200);
    expect(stale.text).toBe(SMALL);

    opened.length = 0;
    const cached = await fetch().set("If-None-Match", `"other", W/${etag}`);
    expect(cached.status).toBe(304);
    expect(opened).toHaveLength(0);
  });

  it("answers HEAD without opening a storage stream", async () => {
    const file = await uploadFile(SMALL, "head@example.com");
    const res = await request(app).head(file.url).set("Cookie", file.cookies);

    expect(res.status).toBe(200);
    expect(res.headers["content-length"]).toBe("20");
    expect(opened).toHaveLength(0);
  });

  it("answers 404 for another user's file and for a file missing from storage", async () => {
    const file = await uploadFile(SMALL, "owner@example.com");
    const other = await signupUser("intruder@example.com");
    const stolen = await request(app).get(file.url).set("Cookie", other.cookies);
    expect(stolen.status).toBe(404);

    await removeFileIfExists(file.key);
    const gone = await request(app).get(file.url).set("Cookie", file.cookies);
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe("NOT_FOUND");
    expect(gone.headers["cache-control"] ?? "").not.toContain("immutable");
  });
});

describe("file preview over a real connection", () => {
  // Too big for the socket buffers to swallow, so the storage stream is still open mid-download.
  const LARGE = "a".repeat(9 * 1024 * 1024);
  let server: Server;

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  async function startDownload(email: string) {
    const file = await uploadFile(LARGE, email);
    const { port } = server.address() as AddressInfo;
    let client: ClientRequest | undefined;
    const response = await new Promise<IncomingMessage>((resolve) => {
      client = get(
        { port, path: file.url, headers: { cookie: file.cookies.join("; ") } },
        (res) => {
          res.pause();
          resolve(res);
        },
      );
    });
    const stream = opened[0];
    if (!stream || !client) throw new Error("No download started");
    return { client, response, stream };
  }

  it("destroys the storage stream when the browser disconnects", async () => {
    const { client, response, stream } = await startDownload("leave@example.com");
    expect(stream.destroyed).toBe(false);
    response.on("error", () => undefined);
    client.destroy();

    await vi.waitFor(() => expect(stream.destroyed).toBe(true), { timeout: 5_000 });
    expect(stream.readableEnded).toBe(false);
  });

  it("cuts the response off, not completes it, when storage breaks mid-stream", async () => {
    const { response, stream } = await startDownload("break@example.com");
    let received = 0;
    const closed = new Promise((r) => response.once("close", r));
    response.on("error", () => undefined);
    stream.destroy(new Error("storage went away"));
    response.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    response.resume();
    await closed;

    expect(response.complete).toBe(false);
    expect(received).toBeLessThan(LARGE.length);
  });
});
