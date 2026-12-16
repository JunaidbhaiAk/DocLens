// Regenerates mixed-text-image.pdf (TECH-05): two real text lines above a large scanned image.
// The image is page 1 of eval/docs/home-insurance-policy.pdf rendered to PNG, so it holds real
// content that only vision can read. Mirrors the owner's "Sample Scanned Copy" upload shape.
// Run from api/: npx tsx test/fixtures/makeMixedSample.ts
import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { renderPdfPageToPng } from "../../src/ingestion/renderPage.js";

const source = await readFile(new URL("../../../eval/docs/home-insurance-policy.pdf", import.meta.url));
const out = await PDFDocument.create();
const font = await out.embedFont(StandardFonts.Helvetica);
const png = await out.embedPng(Buffer.from(await renderPdfPageToPng(source, 0), "base64"));

const page = out.addPage([595, 842]);
page.drawText("Sample Scanned Copy:", { x: 50, y: 800, size: 14, font });
page.drawText("Academic Year : 2012-2013", { x: 50, y: 780, size: 14, font });
const width = 495;
const height = Math.round((width * png.height) / png.width);
page.drawImage(png, { x: 50, y: 760 - height, width, height });

const bytes = await out.save();
await writeFile(new URL("./mixed-text-image.pdf", import.meta.url), bytes);
console.log(`mixed-text-image.pdf: ${bytes.length} bytes, image ${width}x${height} pt`);
