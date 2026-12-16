import { PDFDocument, StandardFonts } from "pdf-lib";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    const answer = "OK [1].";
    onToken(answer);
    return answer;
  }),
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
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: mockStreamAnswer,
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

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((b) => b.trim().length > 0)
    .map((block) => {
      let event = "message";
      let dataStr = "";
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataStr += line.slice(5).trim();
        }
      }
      return { event, data: dataStr ? JSON.parse(dataStr) : null };
    });
}

async function createMultiPagePdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Page ${i + 1} content for boundary test.`, { x: 50, y: 700, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

describe("Free-tier Boundaries & Validation", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("enforces MAX_DOCS_PER_USER with 400 DOC_LIMIT_REACHED", async () => {
    const user = await signupUser("doclimit@example.com");
    const mutableEnv = env as { MAX_DOCS_PER_USER: number };
    const orig = mutableEnv.MAX_DOCS_PER_USER;
    mutableEnv.MAX_DOCS_PER_USER = 2;

    try {
      for (let i = 1; i <= 2; i++) {
        const res = await request(app)
          .post("/api/documents")
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", user.cookies)
          .attach("file", Buffer.from(`Doc ${i}`, "utf8"), `d${i}.txt`);
        expect(res.status).toBe(201);
      }

      const overRes = await request(app)
        .post("/api/documents")
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .attach("file", Buffer.from("Doc 3", "utf8"), "d3.txt");
      expect(overRes.status).toBe(400);
      expect(overRes.body.error.code).toBe("DOC_LIMIT_REACHED");
    } finally {
      mutableEnv.MAX_DOCS_PER_USER = orig;
    }
  });

  it("fails PDFs exceeding MAX_PAGES with TOO_MANY_PAGES", async () => {
    const user = await signupUser("pagelimit@example.com");
    const mutableEnv = env as { MAX_PAGES: number };
    const orig = mutableEnv.MAX_PAGES;
    mutableEnv.MAX_PAGES = 2;

    try {
      const pdfBytes = await createMultiPagePdf(3);
      const up = await request(app)
        .post("/api/documents")
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .attach("file", pdfBytes, "three-pages.pdf");
      expect(up.status).toBe(201);

      const vId = up.body.latestVersion.id as string;
      await runIngestionPipeline(vId);

      const ver = await prisma.documentVersion.findUnique({ where: { id: vId } });
      expect(ver?.status).toBe("FAILED");
      expect(ver?.errorCode).toBe("TOO_MANY_PAGES");
      expect(ver?.errorMessage).toContain("2-page limit");
    } finally {
      mutableEnv.MAX_PAGES = orig;
    }
  });

  it("fails documents exceeding MAX_CHUNKS_PER_DOC with CONTEXT_LIMIT_EXCEEDED", async () => {
    const user = await signupUser("chunklimit@example.com");
    const mutableEnv = env as { MAX_CHUNKS_PER_DOC: number };
    const orig = mutableEnv.MAX_CHUNKS_PER_DOC;
    mutableEnv.MAX_CHUNKS_PER_DOC = 2;

    try {
      const longDoc = [
        "# Section One\n\n" + "Word ".repeat(450),
        "# Section Two\n\n" + "Another ".repeat(450),
        "# Section Three\n\n" + "Third ".repeat(450),
      ].join("\n\n");

      const up = await request(app)
        .post("/api/documents")
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .attach("file", Buffer.from(longDoc, "utf8"), "many-chunks.md");
      expect(up.status).toBe(201);

      const vId = up.body.latestVersion.id as string;
      await runIngestionPipeline(vId);

      const ver = await prisma.documentVersion.findUnique({ where: { id: vId } });
      expect(ver?.status).toBe("FAILED");
      expect(ver?.errorCode).toBe("CONTEXT_LIMIT_EXCEEDED");
    } finally {
      mutableEnv.MAX_CHUNKS_PER_DOC = orig;
    }
  });

  it("emits CONTEXT_TOO_LARGE SSE error when retrieved context exceeds MAX_CONTEXT_TOKENS", async () => {
    const user = await signupUser("ctxlimit@example.com");
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual leave policy grants 20 days per year.", "utf8"), "leave.txt");
    await runIngestionPipeline(up.body.latestVersion.id as string);

    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});

    const mutableEnv = env as { MAX_CONTEXT_TOKENS: number };
    const orig = mutableEnv.MAX_CONTEXT_TOKENS;
    mutableEnv.MAX_CONTEXT_TOKENS = 20;

    try {
      const askRes = await request(app)
        .post(`/api/conversations/${conv.body.id}/messages`)
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .send({ question: "annual leave" });

      expect(mockStreamAnswer).not.toHaveBeenCalled();
      const events = parseSseEvents(askRes.text);
      const errEvent = events.find((e) => e.event === "error");
      expect(errEvent?.data).toMatchObject({
        code: "CONTEXT_TOO_LARGE",
      });
    } finally {
      mutableEnv.MAX_CONTEXT_TOKENS = orig;
    }
  });
});
