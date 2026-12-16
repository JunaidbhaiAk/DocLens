// Regenerates scanned-sample.pdf: every page of eval/docs/security-policy.pdf rendered to PNG and
// embedded as an image, so the result has no text layer and each page needs vision.
// Run from api/: npx tsx test/fixtures/makeScannedSample.ts
import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { renderPdfPageToPng } from "../../src/ingestion/renderPage.js";

const source = await readFile(new URL("../../../eval/docs/security-policy.pdf", import.meta.url));
const probe = await getDocument({ data: new Uint8Array(source), verbosity: 0 }).promise;
const out = await PDFDocument.create();
for (let i = 0; i < probe.numPages; i++) {
  const png = await out.embedPng(Buffer.from(await renderPdfPageToPng(source, i), "base64"));
  const height = Math.round((595 * png.height) / png.width);
  const page = out.addPage([595, height]);
  page.drawImage(png, { x: 0, y: 0, width: 595, height });
}
await probe.destroy();
const bytes = await out.save();
await writeFile(new URL("./scanned-sample.pdf", import.meta.url), bytes);
console.log(`scanned-sample.pdf: ${probe.numPages} pages, ${bytes.length} bytes`);
