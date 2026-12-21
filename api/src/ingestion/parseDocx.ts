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
import { applyDocxNumbering } from "./docxNumberDocument.js";
import { normalizeDocxHtmlTables } from "./docxTables.js";
import { IngestionError, type ParsedDocument } from "./types.js";

export async function parseDocx(filePath: string): Promise<ParsedDocument> {
  let markdown: string;
  const images: DocxImage[] = [];
  try {
    const buffer = await readFile(filePath);
    // Headers, footers and Word's list numbers live outside what mammoth reads. If JSZip cannot
    // open the file or a pass fails, keep mammoth's own output rather than failing the upload.
    let headerFooter: HeaderFooterLines = { header: [], footer: [] };
    let docx: Buffer = buffer;
    try {
      const zip = await JSZip.loadAsync(buffer);
      headerFooter = await readHeaderFooter(zip);
      if (await applyDocxNumbering(zip)) {
        docx = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
      }
    } catch {
      // body only, numbering as mammoth renders it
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
    let result: Awaited<ReturnType<typeof mammoth.convertToHtml>>;
    try {
      result = await mammoth.convertToHtml({ buffer: docx }, { convertImage });
    } catch (err) {
      // The numbering pass rewrote word/document.xml; if mammoth cannot read the rewrite, the
      // original file still can. Never fail an upload over a numbering prefix.
      if (docx === buffer) throw err;
      images.length = 0;
      result = await mammoth.convertToHtml({ buffer }, { convertImage });
    }
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
    });
    turndown.use(gfm);

    const html = addHeaderFooterHtml(
      imageTagsToPlaceholders(normalizeDocxHtmlTables(result.value)),
      headerFooter,
    );
    // turndown escapes the dot of a leading number ("1\. Intro"); in a heading that would only show
    // as a stray backslash in the section name, and a heading cannot turn into a list item.
    markdown = turndown.turndown(html).trim().replace(/^(#{1,6} \d+)\\\./gm, "$1.");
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
