import { env } from "../env.js";
import { runParser } from "../parsing/parserProcess.js";
import { readVisionPages } from "./pdfVision.js";
import {
  countNonSpace,
  IngestionError,
  MIN_TEXT_CHARS,
  type ParsedDocument,
  type VisionRead,
  VisionRetryError,
} from "./types.js";

const UNREAD_MESSAGE = "Scanned pages couldn't be read right now. Please try again later.";

export interface ParsePdfOptions {
  /** Last background attempt: finish with what was read instead of asking for a retry. */
  finalAttempt?: boolean;
  /** Pages an earlier attempt got out of vision. */
  alreadyRead?: VisionRead;
  /** Aborted when this worker must stop working on the document. */
  signal?: AbortSignal;
}

export async function parsePdf(
  buffer: Buffer,
  options: ParsePdfOptions = {},
): Promise<ParsedDocument> {
  const { totalPages, pages, candidates, visionPdfs } = await runParser(
    {
      op: "pdf",
      file: buffer,
      maxPages: env.MAX_PAGES,
      imageCoverage: env.VISION_IMAGE_COVERAGE,
      maxVisionPages: env.MAX_VISION_PAGES,
      skipPages: options.alreadyRead?.pages.flatMap((p) => p.page ?? []) ?? [],
    },
    options.signal,
  );

  const vision = await readVisionPages(buffer, pages, candidates, {
    visionPdfs,
    alreadyRead: options.alreadyRead,
    signal: options.signal,
  });
  if (vision.unreadPages.length > 0) {
    // Pages with no text layer failed on both providers. An outage usually clears, so ask the
    // pipeline for another attempt; on the last one keep what was read, or fail honestly.
    if (vision.retryLater && !options.finalAttempt) {
      throw new VisionRetryError(UNREAD_MESSAGE, {
        pages: pages.filter((p) => p.page !== null && vision.visionPages.includes(p.page)),
        providers: vision.visionProviders,
      });
    }
    if (!pages.some((p) => countNonSpace(p.markdown) >= MIN_TEXT_CHARS)) {
      throw new IngestionError("VISION_UNAVAILABLE", UNREAD_MESSAGE);
    }
  }

  return {
    pageCount: totalPages,
    pages,
    parseStats: {
      totalPages,
      visionPages: vision.visionPages,
      fallbackPages: vision.fallbackPages,
      imagePages: vision.imagePages,
      skippedVisionPages: vision.skippedVisionPages,
      unreadPages: vision.unreadPages,
      visionDurationMs: vision.durationMs,
      visionProviders: vision.visionProviders,
    },
  };
}
