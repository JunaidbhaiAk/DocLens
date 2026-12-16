import { PDFDocument } from "pdf-lib";
import { env } from "../env.js";
import { isDailyQuotaError, transcribePage } from "../lib/llm.js";
import { LONG_DOWN_MS, markDown, markDownForError } from "../lib/providerHealth.js";
import { shouldFallback } from "../lib/retryPolicy.js";
import { renderPdfPageToPng } from "./renderPage.js";
import type { ParseStats } from "./types.js";

// Logos and icons are smaller than both limits; scans and photographed pages exceed one.
const MIN_SIDE_PX = 300;
const MIN_BYTES = 30 * 1024;
const MAX_PAGE_SIDE_PT = 1600;

export interface DocxImage {
  contentType: string;
  bytes: Buffer;
}

export const IMAGE_PLACEHOLDER_PREFIX = "DOCLENS_IMAGE_";

/** Replaces each `<img>` mammoth emitted (src `doclens-image-N`) with the text DOCLENS_IMAGE_N. */
export function imageTagsToPlaceholders(html: string): string {
  return html.replace(
    /<img\b[^>]*\bsrc="doclens-image-(\d+)"[^>]*\/?>/gi,
    (_tag, n: string) => `${IMAGE_PLACEHOLDER_PREFIX}${n}`,
  );
}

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

function isSupportedType(contentType: string): "png" | "jpg" | null {
  const type = contentType.toLowerCase();
  if (type === "image/png") return "png";
  if (type === "image/jpeg" || type === "image/jpg") return "jpg";
  return null;
}

/** Wraps one image in a 1-page PDF so it goes through the same vision path as a scanned page. */
async function imageToPdf(kind: "png" | "jpg", bytes: Buffer): Promise<{ pdf: Buffer; eligible: boolean }> {
  const doc = await PDFDocument.create();
  const img = kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const eligible = bytes.length >= MIN_BYTES || (img.width >= MIN_SIDE_PX && img.height >= MIN_SIDE_PX);
  const scale = Math.min(1, MAX_PAGE_SIDE_PT / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const page = doc.addPage([width, height]);
  page.drawImage(img, { x: 0, y: 0, width, height });
  return { pdf: Buffer.from(await doc.save()), eligible };
}

export interface ImageReading {
  /** Transcriptions by image ordinal (1-based). Unread images are absent. */
  texts: Map<number, string>;
  stats: Pick<ParseStats, "visionPages" | "fallbackPages" | "visionProviders" | "skippedImages" | "visionDurationMs">;
}

/**
 * Reads the eligible images (PNG or JPEG, not a logo, in document order, at most MAX_VISION_PAGES)
 * with the same transcribePage call scanned PDF pages use. Never throws: a page of text must not
 * fail because an image could not be read.
 */
export async function readDocxImages(images: DocxImage[]): Promise<ImageReading> {
  const texts = new Map<number, string>();
  const visionPages: number[] = [];
  const fallbackPages: number[] = [];
  const visionProviders = { gemini: 0, openai: 0 };
  let skippedImages = 0;
  const startedAt = Date.now();

  const queue: Array<{ ordinal: number; pdf: Buffer }> = [];
  for (const [index, image] of images.entries()) {
    const kind = isSupportedType(image.contentType);
    if (!kind || queue.length >= env.MAX_VISION_PAGES) {
      skippedImages++;
      continue;
    }
    try {
      const { pdf, eligible } = await imageToPdf(kind, image.bytes);
      if (eligible) {
        queue.push({ ordinal: index + 1, pdf });
      } else {
        skippedImages++;
      }
    } catch {
      skippedImages++;
    }
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const item = queue[cursor++];
      if (!item) continue;
      try {
        const result = await transcribePage({
          pdfBase64: item.pdf.toString("base64"),
          renderPng: () => renderPdfPageToPng(item.pdf, 0),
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
        if (isDailyQuotaError(err)) {
          markDown("gemini", LONG_DOWN_MS);
        } else if (shouldFallback(err)) {
          markDownForError("gemini", err);
        }
        fallbackPages.push(item.ordinal);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));

  visionPages.sort((a, b) => a - b);
  fallbackPages.sort((a, b) => a - b);
  return {
    texts,
    stats: {
      visionPages,
      fallbackPages,
      visionProviders,
      skippedImages,
      visionDurationMs: queue.length > 0 ? Date.now() - startedAt : 0,
    },
  };
}
