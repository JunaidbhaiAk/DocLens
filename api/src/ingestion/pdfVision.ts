import { env } from "../env.js";
import { isDailyQuotaError, transcribePage } from "../lib/llm.js";
import { LONG_DOWN_MS, markDown, markDownForError, type Provider } from "../lib/providerHealth.js";
import { isTerminalQuotaError, shouldFallback } from "../lib/retryPolicy.js";
import { AppError } from "../lib/errors.js";
import { renderInParser } from "../parsing/parserProcess.js";
import {
  countNonSpace,
  MIN_TEXT_CHARS,
  type ParsedPage,
  type VisionCandidate,
  type VisionRead,
} from "./types.js";

/** With no 1-page PDF of its own (see extractPdf), the page goes to vision as a picture. */
async function transcribeSinglePdfPage(
  buffer: Buffer,
  pageIndex: number,
  pdfBase64: string | undefined,
  signal?: AbortSignal,
): Promise<{ text: string; provider: Provider }> {
  if (pdfBase64 === undefined) {
    const png = await renderInParser(buffer, pageIndex, signal);
    return transcribePage({ pngBase64: png, renderPng: async () => png });
  }
  // The PNG is rendered only if the NIM fallback runs (Gemini down or failed).
  return transcribePage({
    pdfBase64,
    renderPng: () => renderInParser(Buffer.from(pdfBase64, "base64"), 0, signal),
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

export interface ReadVisionOptions {
  /** 1-page PDFs by page number, from the parser process. */
  visionPdfs?: Record<string, string>;
  alreadyRead?: VisionRead;
  signal?: AbortSignal;
}

/**
 * Sends the candidate pages (given best first, at most MAX_VISION_PAGES) to vision, three at a time,
 * and writes each transcription over the page's text-layer Markdown. transcribePage tries Gemini,
 * then NIM vision; if both fail the page keeps its text layer instead of failing the document.
 * Pages in `alreadyRead` take their text from it, and still count towards the cap and the stats.
 */
export async function readVisionPages(
  buffer: Buffer,
  pages: ParsedPage[],
  candidates: VisionCandidate[],
  { visionPdfs = {}, alreadyRead, signal }: ReadVisionOptions = {},
): Promise<VisionOutcome> {
  const targets = candidates.slice(0, env.MAX_VISION_PAGES);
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
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, unsent.length) }, async () => {
      while (cursor < unsent.length) {
        signal?.throwIfAborted();
        const target = unsent[cursor++];
        const entry = target ? pages[target.page - 1] : undefined;
        if (!target || !entry) continue;
        try {
          const result = await transcribeSinglePdfPage(
            buffer,
            target.page - 1,
            visionPdfs[target.page],
            signal,
          );
          entry.markdown = result.text;
          providers[result.provider]++;
          succeeded.push(target.page);
        } catch (err) {
          signal?.throwIfAborted();
          // Our own parser process not starting says nothing about Gemini.
          if (err instanceof AppError && err.code === "PARSER_UNAVAILABLE") {
            failures.set(target.page, err);
          } else if (isDailyQuotaError(err)) {
            markDown("gemini", LONG_DOWN_MS, ["text"]);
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
    skippedVisionPages: candidates.slice(env.MAX_VISION_PAGES).map((c) => c.page).sort(byPage),
    unreadPages,
    retryLater,
    visionProviders: providers,
    durationMs: unsent.length > 0 ? Date.now() - startedAt : 0,
  };
}
