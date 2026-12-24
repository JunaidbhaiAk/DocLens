import { PDFDocument } from "pdf-lib";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { imageCoverage } from "../ingestion/imageCoverage.js";
import { IngestionError, type VisionCandidate, type VisionReason } from "../ingestion/types.js";
import { extractPageText } from "./pageText.js";
import type { ParserResults } from "./requests.js";

export interface ExtractPdfLimits {
  maxPages: number;
  imageCoverage: number;
  maxVisionPages: number;
  skipPages: number[];
}

// Pages with nothing to fall back on come first, so the cap never spends vision on a page whose
// text layer is fine while a blank scan goes unread.
const PRIORITY: Record<VisionReason, number> = { noText: 0, table: 1, image: 2 };

/** No-text pages, then table-like, then image-coverage; page order within each group. */
export function orderVisionCandidates(candidates: VisionCandidate[]): VisionCandidate[] {
  return [...candidates].sort(
    (a, b) => PRIORITY[a.reason] - PRIORITY[b.reason] || a.page - b.page,
  );
}

type PdfDocument = Awaited<ReturnType<typeof getDocument>["promise"]>;

async function visionReason(
  page: Awaited<ReturnType<PdfDocument["getPage"]>>,
  textReason: VisionReason | null,
  coverage: number,
): Promise<VisionReason | null> {
  if (textReason) return textReason;
  // A little real text above a big scan passes the text rule, so also look at the images.
  // Skipped for pages already headed to vision: getOperatorList is the costly part.
  const { fnArray, argsArray } = await page.getOperatorList();
  return imageCoverage(fnArray, argsArray, OPS, page.view) >= coverage ? "image" : null;
}

async function readPages(pdfDoc: PdfDocument, coverage: number) {
  const pages: ParserResults["pdf"]["pages"] = [];
  const candidates: VisionCandidate[] = [];
  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const annotations = await page.getAnnotations().catch(() => []);
    const extracted = extractPageText(textContent.items, annotations, page.view);
    pages.push({ page: pageNum, markdown: extracted.markdown });
    const reason = await visionReason(page, extracted.vision, coverage);
    if (reason) candidates.push({ page: pageNum, reason });
    // pdfjs keeps each page's decoded images until told otherwise: an ordinary 9 MB colour scan
    // then peaks around 500 MB, at the process limit, instead of around 300 MB.
    page.cleanup();
  }
  return { pages, candidates };
}

/**
 * A 1-page PDF of each page. Left out, so that the parent sends a picture of it instead: a page
 * pdf-lib cannot copy, and every page of a file it cannot load or that is owner-password encrypted
 * (pdf-lib cannot decrypt the copied streams, so the page would arrive blank).
 */
async function copyPages(buffer: Buffer, pageNumbers: number[]): Promise<Record<string, string>> {
  const copies: Record<string, string> = {};
  if (pageNumbers.length === 0) return copies;
  const source = await PDFDocument.load(buffer, { ignoreEncryption: true }).catch(() => null);
  if (!source || source.isEncrypted) return copies;
  for (const pageNumber of pageNumbers) {
    try {
      const single = await PDFDocument.create();
      const [copied] = await single.copyPages(source, [pageNumber - 1]);
      if (!copied) continue;
      single.addPage(copied);
      copies[pageNumber] = await single.saveAsBase64();
    } catch {
      // this page goes as a picture
    }
  }
  return copies;
}

export async function extractPdf(buffer: Buffer, limits: ExtractPdfLimits): Promise<ParserResults["pdf"]> {
  const loadingTask = getDocument({
    // A copy: pdfjs takes over the memory it is given, and pdf-lib reads the file afterwards.
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    verbosity: 0,
  });

  let pdfDoc: PdfDocument;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    const errName = err instanceof Error ? err.name : "";
    if (errName === "PasswordException") {
      throw new IngestionError(
        "PDF_ENCRYPTED",
        "This PDF is password-protected. Remove the password and upload again.",
      );
    }
    throw new IngestionError("PARSE_FAILED", "Could not read this PDF file.");
  }

  let read: Awaited<ReturnType<typeof readPages>>;
  const totalPages = pdfDoc.numPages;
  try {
    if (totalPages > limits.maxPages) {
      throw new IngestionError("TOO_MANY_PAGES", `This PDF exceeds the ${limits.maxPages}-page limit.`);
    }
    read = await readPages(pdfDoc, limits.imageCoverage);
  } finally {
    // Before pdf-lib starts, so the two libraries' copies of the file are not held at once.
    await loadingTask.destroy().catch(() => undefined);
  }
  const ordered = orderVisionCandidates(read.candidates);
  const toSend = ordered
    .slice(0, limits.maxVisionPages)
    .map((candidate) => candidate.page)
    .filter((page) => !limits.skipPages.includes(page));
  return { totalPages, pages: read.pages, candidates: ordered, visionPdfs: await copyPages(buffer, toSend) };
}
