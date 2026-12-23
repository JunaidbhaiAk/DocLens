import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent } = vi.hoisted(() => ({ mockGenerateContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent },
  })),
}));

import { env } from "../src/env.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { RENDER_LONG_SIDE_PX, renderPdfPageToPng } from "../src/ingestion/renderPage.js";
import { transcribePage } from "../src/lib/llm.js";
import { isDown, markDown } from "../src/lib/providerHealth.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

const EVAL_PDF = fileURLToPath(new URL("../../eval/docs/benefits-handbook.pdf", import.meta.url));
const SCANNED_FIXTURE = fileURLToPath(new URL("./fixtures/scanned-sample.pdf", import.meta.url));

describe("TECH-03 Phase B: real page rendering (no mocks)", () => {
  it("renders page 1 of an eval PDF to a valid, non-blank PNG within the size cap", async () => {
    const buffer = await readFile(EVAL_PDF);
    const png = Buffer.from(await renderPdfPageToPng(buffer, 0), "base64");

    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(Math.max(width, height)).toBeLessThanOrEqual(RENDER_LONG_SIDE_PX);
    expect(Math.max(width, height)).toBeGreaterThan(RENDER_LONG_SIDE_PX - 5);

    // Non-blank: the text must have been drawn (a blank white page is the pdfjs-in-Node failure mode).
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(await loadImage(png), 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    let darkPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if ((pixels[i] ?? 255) < 100) {
        darkPixels++;
      }
    }
    expect(darkPixels).toBeGreaterThan(2000);
  });
});

describe("TECH-03 Phase B: NIM vision fallback", () => {
  const mutableEnv = env as unknown as Record<string, string>;
  const keys = ["GEMINI_API_KEY", "OPENAI_API_KEY", "LLM_MODEL_VISION_FALLBACK"];
  const orig = Object.fromEntries(keys.map((key) => [key, mutableEnv[key]]));
  const mockFetch = vi.fn<typeof fetch>();
  const forbidden = () => Object.assign(new Error("PERMISSION_DENIED"), { status: 403 });
  const nimReply = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 5 } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  beforeEach(() => {
    mockFetch.mockReset();
    mockGenerateContent.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    Object.assign(mutableEnv, {
      GEMINI_API_KEY: "gemini-test-key",
      OPENAI_API_KEY: "nvapi-test-key",
      LLM_MODEL_VISION_FALLBACK: "nvidia/test-vl",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    Object.assign(mutableEnv, orig);
  });

  function visionRequest(callIndex = 0) {
    return JSON.parse(String(mockFetch.mock.calls[callIndex]?.[1]?.body)) as {
      model: string;
      messages: Array<{
        content: Array<{ type: string; text?: string; image_url?: { url: string } }>;
      }>;
    };
  }

  it("renderPng is not called when Gemini succeeds", async () => {
    mockGenerateContent.mockResolvedValue({ text: "Gemini page" });
    const renderPng = vi.fn(async () => "AAAA");

    const result = await transcribePage({ pdfBase64: "JVBERg==", renderPng });
    expect(result).toEqual({ text: "Gemini page", provider: "gemini" });
    expect(renderPng).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("Gemini 403 -> NIM is called with an image_url data URI and Gemini is marked down", async () => {
    mockGenerateContent.mockRejectedValue(forbidden());
    mockFetch.mockResolvedValue(nimReply("## NIM page"));
    const renderPng = vi.fn(async () => "UE5HREFUQQ==");

    const result = await transcribePage({ pdfBase64: "JVBERg==", renderPng });
    expect(result).toEqual({ text: "## NIM page", provider: "openai" });
    expect(renderPng).toHaveBeenCalledTimes(1);
    expect(isDown("gemini")).toBe(true);

    const body = visionRequest();
    expect(body.model).toBe("nvidia/test-vl");
    const parts = body.messages[0]?.content ?? [];
    expect(parts[0]?.type).toBe("text");
    expect(parts[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,UE5HREFUQQ==" },
    });
  });

  it("Gemini marked down -> NIM is called without trying Gemini", async () => {
    markDown("gemini", 60_000);
    mockFetch.mockResolvedValue(nimReply("## NIM page"));

    const result = await transcribePage({ pdfBase64: "JVBERg==", renderPng: async () => "AAAA" });
    expect(result.provider).toBe("openai");
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("both providers fail -> transcribePage throws Gemini's error", async () => {
    mockGenerateContent.mockRejectedValue(forbidden());
    mockFetch.mockImplementation(async () => new Response("denied", { status: 403 }));

    await expect(
      transcribePage({ pdfBase64: "JVBERg==", renderPng: async () => "AAAA" }),
    ).rejects.toMatchObject({ status: 403, message: "PERMISSION_DENIED" });
  });

  it("empty LLM_MODEL_VISION_FALLBACK disables the fallback and never renders", async () => {
    mutableEnv.LLM_MODEL_VISION_FALLBACK = "";
    mockGenerateContent.mockRejectedValue(forbidden());
    const renderPng = vi.fn(async () => "AAAA");

    await expect(transcribePage({ pdfBase64: "JVBERg==", renderPng })).rejects.toMatchObject({
      status: 403,
    });
    expect(renderPng).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("a render failure is not a NIM outage: it does not mark NIM down", async () => {
    markDown("gemini", 60_000);
    const renderPng = vi.fn(async () => {
      throw new Error("canvas exploded");
    });

    await expect(transcribePage({ pdfBase64: "JVBERg==", renderPng })).rejects.toBeDefined();
    expect(isDown("openai")).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  describe("parsePdf", () => {
    it("scanned fixture (no text layer): Gemini 403 -> every page is read by NIM from a rendered PNG", async () => {
      mockGenerateContent.mockRejectedValue(forbidden());
      let call = 0;
      mockFetch.mockImplementation(async () => nimReply(`## Vision page ${++call}`));

      const parsed = await parsePdf(await readFile(SCANNED_FIXTURE));
      expect(parsed.pageCount).toBe(2);
      expect(parsed.parseStats.visionPages).toEqual([1, 2]);
      expect(parsed.parseStats.fallbackPages).toEqual([]);
      expect(parsed.parseStats.visionProviders).toEqual({ gemini: 0, openai: 2 });
      expect(parsed.pages.map((p) => p.markdown).sort()).toEqual([
        "## Vision page 1",
        "## Vision page 2",
      ]);

      for (let i = 0; i < 2; i++) {
        const url = visionRequest(i).messages[0]?.content[1]?.image_url?.url ?? "";
        expect(url.startsWith("data:image/png;base64,iVBORw0KGgo")).toBe(true);
      }
    });

    it("both providers fail -> the page keeps its text layer and is listed as unread (last attempt)", async () => {
      mockGenerateContent.mockRejectedValue(forbidden());
      mockFetch.mockImplementation(async () => new Response("denied", { status: 403 }));
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      pdf
        .addPage([595, 842])
        .drawText("This page has a normal text layer of plain prose.", { x: 50, y: 750, size: 12, font });
      pdf.addPage([595, 842]).drawText("p2", { x: 50, y: 750, size: 12, font });
      await mkdir(TEST_FILES_DIR, { recursive: true });
      const path = join(TEST_FILES_DIR, "vision-both-fail.pdf");
      await writeFile(path, Buffer.from(await pdf.save()));

      // TECH-06 F6: before the last attempt this would ask for a retry instead.
      const parsed = await parsePdf(await readFile(path), { finalAttempt: true });
      expect(parsed.pages[1]?.markdown).toBe("p2");
      expect(parsed.parseStats.fallbackPages).toEqual([2]);
      expect(parsed.parseStats.unreadPages).toEqual([2]);
      expect(parsed.parseStats.visionPages).toEqual([]);
      expect(parsed.parseStats.visionProviders).toEqual({ gemini: 0, openai: 0 });
    });
  });
});
