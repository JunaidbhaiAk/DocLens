import { env } from "../env.js";
import { runParser } from "../parsing/parserProcess.js";
import { fillImagePlaceholders, readDocxImages } from "./docxImages.js";
import type { ParsedDocument } from "./types.js";

export interface ParseDocxOptions {
  /** Aborted when this worker must stop working on the document. */
  signal?: AbortSignal;
}

export async function parseDocx(
  buffer: Buffer,
  options: ParseDocxOptions = {},
): Promise<ParsedDocument> {
  const { markdown, images, skippedImages } = await runParser(
    { op: "docx", file: buffer, maxImages: env.MAX_VISION_PAGES },
    options.signal,
  );
  const reading = await readDocxImages(images, skippedImages, options.signal);
  return {
    pageCount: null,
    pages: [{ page: null, markdown: fillImagePlaceholders(markdown, reading.texts) }],
    parseStats: { totalPages: null, imagePages: [], ...reading.stats },
  };
}
