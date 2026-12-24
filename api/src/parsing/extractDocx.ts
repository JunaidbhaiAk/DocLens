import JSZip from "jszip";
import mammoth from "mammoth";
import { PDFDocument } from "pdf-lib";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { addHeaderFooterHtml, readHeaderFooter, type HeaderFooterLines } from "../ingestion/docxHeaderFooter.js";
import { applyDocxNumbering } from "../ingestion/docxNumberDocument.js";
import { normalizeDocxHtmlTables } from "../ingestion/docxTables.js";
import { IngestionError } from "../ingestion/types.js";
import type { ParserResults } from "./requests.js";

// Logos and icons are smaller than both limits; scans and photographed pages exceed one.
const MIN_SIDE_PX = 300;
const MIN_BYTES = 30 * 1024;
const MAX_PAGE_SIDE_PT = 1600;

interface DocxImage {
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

/** The images worth reading: PNG or JPEG, not a logo, in document order, at most `maxImages`. */
async function pickImages(images: DocxImage[], maxImages: number) {
  const picked: ParserResults["docx"]["images"] = [];
  let skippedImages = 0;
  for (const [index, image] of images.entries()) {
    const kind = isSupportedType(image.contentType);
    if (!kind || picked.length >= maxImages) {
      skippedImages++;
      continue;
    }
    try {
      const { pdf, eligible } = await imageToPdf(kind, image.bytes);
      if (eligible) {
        picked.push({ ordinal: index + 1, pdf: pdf.toString("base64") });
      } else {
        skippedImages++;
      }
    } catch {
      skippedImages++;
    }
  }
  return { images: picked, skippedImages };
}

/** The text as Markdown with a placeholder for each image, and the images vision should read. */
export async function extractDocx(buffer: Buffer, maxImages: number): Promise<ParserResults["docx"]> {
  let markdown: string;
  const images: DocxImage[] = [];
  try {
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

  return { markdown, ...(await pickImages(images, maxImages)) };
}
