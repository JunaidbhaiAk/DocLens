import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent } = vi.hoisted(() => ({ mockGenerateContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent },
  })),
}));

import { env } from "../src/env.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { readVisionPages } from "../src/ingestion/pdfVision.js";
import { resetProviderHealth } from "../src/lib/providerHealth.js";
import type { ParsedPage } from "../src/ingestion/types.js";
import { runParser } from "../src/parsing/parserProcess.js";
import { ENCRYPTED_PDF_TEXT, buildOwnerEncryptedPdf } from "./fixtures/makeEncryptedPdf.js";

const PLAIN_PDF = fileURLToPath(new URL("./fixtures/form-blank.pdf", import.meta.url));

type GeminiPart = { text?: string; inlineData?: { mimeType: string; data: string } };

function geminiParts(): GeminiPart[] {
  const request = mockGenerateContent.mock.calls[0]?.[0] as { contents: Array<{ parts: GeminiPart[] }> };
  return request.contents[0]?.parts ?? [];
}

/** Reads page 1 with vision, given what the parser process really returns for the file. */
async function readFirstPage(buffer: Buffer, pages: ParsedPage[]) {
  // Coverage 0 sends every page to vision.
  const limits = { maxPages: 10, imageCoverage: 0, maxVisionPages: 1, skipPages: [] };
  const { visionPdfs } = await runParser({ op: "pdf", file: buffer, ...limits });
  return readVisionPages(buffer, pages, [{ page: 1, reason: "noText" }], { visionPdfs });
}

async function darkPixels(pngBase64: string): Promise<number> {
  const png = Buffer.from(pngBase64, "base64");
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  let dark = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i] ?? 255) < 100) dark++;
  }
  return dark;
}

describe("TECH-07 F8: owner-password PDFs go to Gemini as an image", () => {
  const mutableEnv = env as unknown as Record<string, string>;
  const origKey = mutableEnv.GEMINI_API_KEY;

  beforeEach(() => {
    resetProviderHealth();
    mockGenerateContent.mockReset();
    mockGenerateContent.mockResolvedValue({ text: "Statement balance 1,234.56 GBP" });
    mutableEnv.GEMINI_API_KEY = "gemini-test-key";
  });

  afterAll(() => {
    mutableEnv.GEMINI_API_KEY = origKey ?? "";
  });

  it("the fixture is an owner-password PDF: pdfjs opens it and reads the text, parsePdf does not call it encrypted", async () => {
    const buffer = buildOwnerEncryptedPdf();
    const doc = await getDocument({ data: new Uint8Array(buffer), verbosity: 0 }).promise;
    const content = await (await doc.getPage(1)).getTextContent();
    expect(content.items.map((i) => ("str" in i ? i.str : "")).join("")).toBe(ENCRYPTED_PDF_TEXT);
    await doc.destroy();
  });

  it("sends Gemini a non-blank image/png of the page, not application/pdf", async () => {
    const buffer = buildOwnerEncryptedPdf();
    const pages: ParsedPage[] = [{ page: 1, markdown: "" }];

    const outcome = await readFirstPage(buffer, pages);

    expect(outcome.visionPages).toEqual([1]);
    expect(outcome.visionProviders).toEqual({ gemini: 1, openai: 0 });
    expect(pages[0]?.markdown).toBe("Statement balance 1,234.56 GBP");
    const [, page] = geminiParts();
    expect(page?.inlineData?.mimeType).toBe("image/png");
    expect(Buffer.from(page?.inlineData?.data ?? "", "base64").subarray(1, 4).toString()).toBe("PNG");
    // the rendered page has the text drawn on it (a copied encrypted page is blank)
    expect(await darkPixels(page?.inlineData?.data ?? "")).toBeGreaterThan(300);
  });

  it("still sends an unencrypted PDF as a one-page application/pdf", async () => {
    const buffer = await readFile(PLAIN_PDF);
    const pages: ParsedPage[] = [{ page: 1, markdown: "" }];

    await readFirstPage(buffer, pages);

    const [, page] = geminiParts();
    expect(page?.inlineData?.mimeType).toBe("application/pdf");
    expect(Buffer.from(page?.inlineData?.data ?? "", "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("keeps the fallback rules: Gemini 403 on an encrypted page falls back to NIM with the same PNG", async () => {
    const forbidden = Object.assign(new Error("PERMISSION_DENIED"), { status: 403 });
    mockGenerateContent.mockRejectedValue(forbidden);
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "NIM page" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", mockFetch);
    const prior = { key: mutableEnv.OPENAI_API_KEY, model: mutableEnv.LLM_MODEL_VISION_FALLBACK };
    Object.assign(mutableEnv, { OPENAI_API_KEY: "nvapi-test-key", LLM_MODEL_VISION_FALLBACK: "nvidia/test-vl" });
    try {
      const pages: ParsedPage[] = [{ page: 1, markdown: "" }];
      const outcome = await readFirstPage(buildOwnerEncryptedPdf(), pages);
      expect(outcome.visionProviders).toEqual({ gemini: 0, openai: 1 });
      expect(pages[0]?.markdown).toBe("NIM page");
      const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as {
        messages: Array<{ content: Array<{ image_url?: { url: string } }> }>;
      };
      expect(body.messages[0]?.content[1]?.image_url?.url).toMatch(/^data:image\/png;base64,/);
    } finally {
      vi.unstubAllGlobals();
      Object.assign(mutableEnv, { OPENAI_API_KEY: prior.key, LLM_MODEL_VISION_FALLBACK: prior.model });
      resetProviderHealth();
    }
  });

  it("parses the encrypted PDF from its text layer without any vision call", async () => {
    const { writeFile, mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "doclens-enc-"));
    try {
      const path = join(dir, "owner.pdf");
      await writeFile(path, buildOwnerEncryptedPdf());
      const parsed = await parsePdf(await readFile(path));
      expect(parsed.pages[0]?.markdown).toBe(ENCRYPTED_PDF_TEXT);
      expect(mockGenerateContent).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
