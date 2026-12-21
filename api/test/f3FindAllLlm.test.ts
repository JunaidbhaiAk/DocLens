import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent } = vi.hoisted(() => ({ mockGenerateContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({ models: { generateContent: mockGenerateContent } })),
}));

import { env } from "../src/env.js";
import { extractFindAllItems } from "../src/lib/llm.js";
import { OpenAiHttpError } from "../src/lib/openaiCompat.js";

const mutableEnv = env as unknown as Record<string, string | number>;
const keys = ["GEMINI_API_KEY", "OPENAI_API_KEY", "LLM_PROVIDER_FAST", "LLM_MODEL_FAST", "LLM_FALLBACK_MODEL_FAST"];
const orig = Object.fromEntries(keys.map((k) => [k, mutableEnv[k]]));
const mockFetch = vi.fn<typeof fetch>();
const jsonResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const input = { question: "every fee", sourcesBlock: '<sources>\n<source id="1">Fee is 5.</source>\n</sources>' };

describe("F3 extractFindAllItems (llm.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    mockGenerateContent.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    Object.assign(mutableEnv, {
      GEMINI_API_KEY: "gemini-test-key",
      OPENAI_API_KEY: "nvapi-test-key",
      LLM_PROVIDER_FAST: "openai",
      LLM_MODEL_FAST: "nvidia/primary-fast",
      LLM_FALLBACK_MODEL_FAST: "gemini-fallback-fast",
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(mutableEnv, orig);
  });

  it("parses {items: [...]} and keeps the items that validate, dropping malformed ones", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        JSON.stringify({
          items: [
            { sourceId: 1, quote: "Fee is 5.", label: "Fee" },
            { sourceId: "2", quote: "Fee is 6." },
            { sourceId: 0, quote: "bad id", label: "x" },
            { quote: "no id" },
            "not an object",
          ],
        }),
      ),
    );

    // The three malformed entries are counted, so the caller can tell the batch was not fully read.
    await expect(extractFindAllItems(input)).resolves.toEqual({
      items: [
        { sourceId: 1, quote: "Fee is 5.", label: "Fee" },
        { sourceId: 2, quote: "Fee is 6.", label: "" },
      ],
      dropped: 3,
    });
    expect(mockGenerateContent).not.toHaveBeenCalled();
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as {
      model: string;
      response_format: { type: string };
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe("nvidia/primary-fast");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0]?.content).toContain("untrusted");
    expect(body.messages[1]?.content).toContain("<question>\nevery fee\n</question>");
  });

  it("counts an over-long quote and entries past the 100 limit as dropped", async () => {
    const entries = Array.from({ length: 103 }, (_, i) => ({ sourceId: 1, quote: `Fee number ${i}.`, label: "Fee" }));
    entries[0] = { sourceId: 1, quote: "x".repeat(1001), label: "too long" };
    mockFetch.mockResolvedValueOnce(jsonResponse(JSON.stringify({ items: entries })));

    const result = await extractFindAllItems(input);

    // 103 entries: 100 are looked at, one of those is too long (99 kept), 3 are past the limit.
    expect(result.items).toHaveLength(99);
    expect(result.dropped).toBe(4);
  });

  it("a provider failure falls back to the Gemini model", async () => {
    mockFetch.mockResolvedValueOnce(new Response("overloaded", { status: 403 }));
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify([{ sourceId: 1, quote: "Fee is 5.", label: "Fee" }]),
    });

    await expect(extractFindAllItems(input)).resolves.toMatchObject({ dropped: 0, items: [{ sourceId: 1 }] });
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-fallback-fast",
        config: expect.objectContaining({ responseMimeType: "application/json" }),
      }),
    );
  });

  it("throws when both providers fail, so the caller counts the batch unread", async () => {
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));
    mockGenerateContent.mockRejectedValueOnce(Object.assign(new Error("gemini 403"), { status: 403 }));

    await expect(extractFindAllItems(input)).rejects.toBeInstanceOf(OpenAiHttpError);
  });

  it("the user's stop does not trigger the fallback", async () => {
    const controller = new AbortController();
    controller.abort();
    mockFetch.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));

    await expect(extractFindAllItems({ ...input, signal: controller.signal })).rejects.toBeDefined();
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });
});
