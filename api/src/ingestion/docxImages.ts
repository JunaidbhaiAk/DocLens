import { isDailyQuotaError, transcribePage } from "../lib/llm.js";
import { LONG_DOWN_MS, markDown, markDownForError } from "../lib/providerHealth.js";
import { shouldFallback } from "../lib/retryPolicy.js";
import { renderInParser } from "../parsing/parserProcess.js";
import type { ParseStats } from "./types.js";

// Turndown escapes underscores, so the placeholder can arrive as DOCLENS\_IMAGE\_1.
const PLACEHOLDER_SOURCE = "DOCLENS\\\\?_IMAGE\\\\?_(\\d+)";

/**
 * Swaps each placeholder for its transcription (own paragraph), or removes it when the image was
 * not read. Inside a table row the text is flattened to one line so the row stays valid.
 */
export function fillImagePlaceholders(markdown: string, texts: Map<number, string>): string {
  const lines = markdown.split("\n").map((line) => {
    const inTable = line.trimStart().startsWith("|");
    return line.replace(new RegExp(PLACEHOLDER_SOURCE, "g"), (_m, n: string) => {
      const text = texts.get(Number(n)) ?? "";
      if (inTable) {
        return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
      }
      return text ? `\n\n${text}\n\n` : "";
    });
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface ImageReading {
  /** Transcriptions by image ordinal (1-based). Unread images are absent. */
  texts: Map<number, string>;
  stats: Pick<ParseStats, "visionPages" | "fallbackPages" | "visionProviders" | "skippedImages" | "visionDurationMs">;
}

/**
 * Reads the images the parser picked (each as a 1-page PDF) with the same transcribePage call
 * scanned PDF pages use. Never throws for an image vision cannot read: a page of text must not
 * fail because an image could not be read. It does throw when the signal aborts.
 */
export async function readDocxImages(
  images: Array<{ ordinal: number; pdf: string }>,
  skippedByParser: number,
  signal?: AbortSignal,
): Promise<ImageReading> {
  const texts = new Map<number, string>();
  const visionPages: number[] = [];
  const fallbackPages: number[] = [];
  const visionProviders = { gemini: 0, openai: 0 };
  let skippedImages = skippedByParser;
  const startedAt = Date.now();

  let cursor = 0;
  const worker = async () => {
    while (cursor < images.length) {
      signal?.throwIfAborted();
      const item = images[cursor++];
      if (!item) continue;
      try {
        const result = await transcribePage({
          pdfBase64: item.pdf,
          renderPng: () => renderInParser(Buffer.from(item.pdf, "base64"), 0, signal),
        });
        const text = result.text.trim();
        if (text) {
          texts.set(item.ordinal, text);
          visionPages.push(item.ordinal);
          visionProviders[result.provider]++;
        } else {
          skippedImages++;
        }
      } catch (err) {
        signal?.throwIfAborted();
        if (isDailyQuotaError(err)) {
          markDown("gemini", LONG_DOWN_MS, ["text"]);
        } else if (shouldFallback(err)) {
          markDownForError("gemini", err);
        }
        fallbackPages.push(item.ordinal);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, images.length) }, worker));

  visionPages.sort((a, b) => a - b);
  fallbackPages.sort((a, b) => a - b);
  return {
    texts,
    stats: {
      visionPages,
      fallbackPages,
      visionProviders,
      skippedImages,
      visionDurationMs: images.length > 0 ? Date.now() - startedAt : 0,
    },
  };
}
