import { PDFDocument } from "pdf-lib";
import { env } from "../env.js";
import { isDailyQuotaError, transcribePage } from "../lib/llm.js";
import { LONG_DOWN_MS, markDown, markDownForError, type Provider } from "../lib/providerHealth.js";
import { isTerminalQuotaError, shouldFallback } from "../lib/retryPolicy.js";
import { renderPdfPageToPng } from "./renderPage.js";
import type { ParsedPage, VisionRead } from "./types.js";

export type VisionReason = "noText" | "table" | "image";

export interface VisionCandidate {
  page: number;
  reason: VisionReason;
}

/** A page with fewer non-space characters than this has no usable text layer. */
export const MIN_TEXT_CHARS = 20;

// Pages with nothing to fall back on come first, so the cap never spends vision on a page whose
// text layer is fine while a blank scan goes unread.
const PRIORITY: Record<VisionReason, number> = { noText: 0, table: 1, image: 2 };

/** No-text pages, then table-like, then image-coverage; page order within each group. */
export function orderVisionCandidates(candidates: VisionCandidate[]): VisionCandidate[] {
  return [...candidates].sort(
    (a, b) => PRIORITY[a.reason] - PRIORITY[b.reason] || a.page - b.page,
  );
}

export function countNonSpace(text: string): number {
  return text.replace(/\s+/g, "").length;
}

async function transcribeSinglePdfPage(
  srcPdf: PDFDocument,
  buffer: Buffer,
  pageIndex: number,
): Promise<{ text: string; provider: Provider }> {
  if (srcPdf.isEncrypted) {
    // An owner-password PDF opens without a password, but copying its page with pdf-lib carries
    // streams it cannot decrypt, so Gemini would get a blank page. pdfjs decrypts it, so send the
    // rendered page as an image instead (the same render the NIM fallback uses).
    const png = await renderPdfPageToPng(buffer, pageIndex);
    return transcribePage({ pngBase64: png, renderPng: async () => png });
  }
  const singlePageDoc = await PDFDocument.create();
  const [copied] = await singlePageDoc.copyPages(srcPdf, [pageIndex]);
  if (!copied) {
    throw new Error("Missing page during extraction");
  }
  singlePageDoc.addPage(copied);
  const base64 = await singlePageDoc.saveAsBase64();
  // The PNG is rendered only if the NIM fallback runs (Gemini down or failed).
  return transcribePage({
    pdfBase64: base64,
    renderPng: () => renderPdfPageToPng(buffer, pageIndex),
  });
}

export interface VisionOutcome {
  visionPages: number[];
  /** Vision failed on both providers; the page keeps whatever its text layer had. */
  fallbackPages: number[];
  imagePages: number[];
  /** Over MAX_VISION_PAGES: never sent to vision. */
  skippedVisionPages: number[];
  /** Failed vision and the text layer is (nearly) empty: nothing of this page was read. */
  unreadPages: number[];
  /** An unread page failed with an outage a later attempt could get past. */
  retryLater: boolean;
  visionProviders: { gemini: number; openai: number };
  durationMs: number;
}

const byPage = (a: number, b: number) => a - b;

/**
 * Sends the candidate pages (best first, at most MAX_VISION_PAGES) to vision, three at a time,
 * and writes each transcription over the page's text-layer Markdown. transcribePage tries Gemini,
 * then NIM vision; if both fail the page keeps its text layer instead of failing the document.
 * Pages in `alreadyRead` take their text from it, and still count towards the cap and the stats.
 */
export async function readVisionPages(
  buffer: Buffer,
  pages: ParsedPage[],
  candidates: VisionCandidate[],
  alreadyRead?: VisionRead,
): Promise<VisionOutcome> {
  const ordered = orderVisionCandidates(candidates);
  const targets = ordered.slice(0, env.MAX_VISION_PAGES);
  const imageReasons = new Set(targets.filter((c) => c.reason === "image").map((c) => c.page));
  const providers = { gemini: 0, openai: 0, ...alreadyRead?.providers };
  const known = new Map(alreadyRead?.pages.map((p) => [p.page, p.markdown]));
  const succeeded: number[] = [];
  const unsent = targets.filter((target) => {
    const text = known.get(target.page);
    const entry = pages[target.page - 1];
    if (text === undefined || !entry) return true;
    entry.markdown = text;
    succeeded.push(target.page);
    return false;
  });
  const failures = new Map<number, unknown>();
  const startedAt = Date.now();

  if (unsent.length > 0) {
    const srcPdf = await PDFDocument.load(buffer, { ignoreEncryption: true });
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, unsent.length) }, async () => {
      while (cursor < unsent.length) {
        const target = unsent[cursor++];
        const entry = target ? pages[target.page - 1] : undefined;
        if (!target || !entry) continue;
        try {
          const result = await transcribeSinglePdfPage(srcPdf, buffer, target.page - 1);
          entry.markdown = result.text;
          providers[result.provider]++;
          succeeded.push(target.page);
        } catch (err) {
          if (isDailyQuotaError(err)) {
            markDown("gemini", LONG_DOWN_MS);
          } else if (shouldFallback(err)) {
            markDownForError("gemini", err);
          }
          failures.set(target.page, err);
        }
      }
    });
    await Promise.all(workers);
  }

  const failed = Array.from(failures.keys()).sort(byPage);
  const unreadPages = failed.filter(
    (page) => countNonSpace(pages[page - 1]?.markdown ?? "") < MIN_TEXT_CHARS,
  );
  // A per-day quota will not clear within the retry window, so it is not worth another attempt.
  const retryLater = unreadPages.some((page) => {
    const err = failures.get(page);
    return shouldFallback(err) && !isTerminalQuotaError(err);
  });

  return {
    visionPages: succeeded.sort(byPage),
    fallbackPages: failed,
    imagePages: targets.filter((c) => imageReasons.has(c.page)).map((c) => c.page).sort(byPage),
    skippedVisionPages: ordered.slice(env.MAX_VISION_PAGES).map((c) => c.page).sort(byPage),
    unreadPages,
    retryLater,
    visionProviders: providers,
    durationMs: unsent.length > 0 ? Date.now() - startedAt : 0,
  };
}
