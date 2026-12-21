import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import mammoth from "mammoth";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { addHeaderFooterHtml, readHeaderFooter, type HeaderFooterLines } from "./docxHeaderFooter.js";
import {
  fillImagePlaceholders,
  imageTagsToPlaceholders,
  readDocxImages,
  type DocxImage,
} from "./docxImages.js";
import { IngestionError, type ParsedDocument } from "./types.js";

function normalizeDocxHtmlTables(html: string): string {
  return html.replace(/<table>[\s\S]*?<\/table>/gi, (tableHtml) => {
    const flatCells = tableHtml.replace(
      /<(td|th)([^>]*)>([\s\S]*?)<\/(td|th)>/gi,
      (_cell, tag: string, attrs: string, inner: string) => {
        const cleaned = inner
          .replace(/<\/p>\s*<p>/gi, " ")
          .replace(/<\/?p>/gi, "")
          .trim();
        return `<${tag}${attrs}>${cleaned}</${tag}>`;
      },
    );

    if (/<thead[\s>]/i.test(flatCells) || /<th[\s>]/i.test(flatCells)) {
      return flatCells;
    }

    return flatCells.replace(
      /<tr>([\s\S]*?)<\/tr>/i,
      (_row, inner: string) =>
        `<thead><tr>${inner.replace(/<td(\b[^>]*)>/gi, "<th$1>").replace(/<\/td>/gi, "</th>")}</tr></thead>`,
    );
  });
}

export async function parseDocx(filePath: string): Promise<ParsedDocument> {
  let markdown: string;
  const images: DocxImage[] = [];
  try {
    const buffer = await readFile(filePath);
    // Headers and footers are outside what mammoth reads; a zip that mammoth can open but JSZip
    // cannot is not worth failing for.
    let headerFooter: HeaderFooterLines = { header: [], footer: [] };
    try {
      headerFooter = await readHeaderFooter(await JSZip.loadAsync(buffer));
    } catch {
      // keep the body only
    }
    // Never base64: an inlined image makes a ~25k-token chunk that the embedding API rejects.
    // Each image is recorded and replaced by a placeholder that is filled after vision reads it.
    const convertImage = mammoth.images.imgElement(async (image) => {
      // Reserve the ordinal before awaiting so it follows document order.
      const slot: DocxImage = { contentType: image.contentType, bytes: Buffer.alloc(0) };
      images.push(slot);
      const ordinal = images.length;
      slot.bytes = await image.readAsBuffer();
      return { src: `doclens-image-${ordinal}` };
    });
    const result = await mammoth.convertToHtml({ buffer }, { convertImage });
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
    });
    turndown.use(gfm);

    const html = addHeaderFooterHtml(
      imageTagsToPlaceholders(normalizeDocxHtmlTables(result.value)),
      headerFooter,
    );
    markdown = turndown.turndown(html).trim();
  } catch {
    throw new IngestionError("PARSE_FAILED", "Could not read this DOCX file.");
  }

  const reading = await readDocxImages(images);
  return {
    pageCount: null,
    pages: [{ page: null, markdown: fillImagePlaceholders(markdown, reading.texts) }],
    parseStats: { totalPages: null, imagePages: [], ...reading.stats },
  };
}
