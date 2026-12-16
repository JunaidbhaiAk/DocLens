import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// Long side of the rendered page. Keeps vision tokens and memory bounded (RULES §11).
export const RENDER_LONG_SIDE_PX = 1600;
const MAX_SCALE = 4;

// useSystemFonts is left off: pdfjs then substitutes a CSS font it cannot draw in Node (blank text).
// Without the font URLs, pdfjs in Node cannot load the 14 standard PDF fonts and draws unembedded text as blank.
const pdfjsDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const STANDARD_FONTS_URL = join(pdfjsDir, "standard_fonts") + "/";
const CMAPS_URL = join(pdfjsDir, "cmaps") + "/";

// ponytail: one render at a time per process (RULES §11) so parallel vision workers never hold several
// full-size bitmaps at once. Renders take ~250 ms against ~2 s vision calls, so the calls stay parallel.
let renderQueue: Promise<unknown> = Promise.resolve();

/**
 * Render one PDF page to a base64 PNG for the NIM vision fallback. In memory only, never on disk.
 * pdfjs loads the same @napi-rs/canvas module for its own Node canvas factory, so the canvas we draw
 * into and the ones pdfjs creates internally (masks, patterns) are compatible.
 */
export function renderPdfPageToPng(pdfBuffer: Buffer, pageIndex: number): Promise<string> {
  const run = renderQueue.then(() => renderNow(pdfBuffer, pageIndex));
  renderQueue = run.catch(() => undefined);
  return run;
}

async function renderNow(pdfBuffer: Buffer, pageIndex: number): Promise<string> {
  const loadingTask = getDocument({
    data: new Uint8Array(pdfBuffer),
    standardFontDataUrl: STANDARD_FONTS_URL,
    cMapUrl: CMAPS_URL,
    cMapPacked: true,
    verbosity: 0,
  });
  try {
    const pdfDoc = await loadingTask.promise;
    const page = await pdfDoc.getPage(pageIndex + 1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(MAX_SCALE, RENDER_LONG_SIDE_PX / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.floor(viewport.width));
    const height = Math.max(1, Math.floor(viewport.height));

    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);

    // pdfjs types expect a DOM CanvasRenderingContext2D; the napi context is the Node equivalent.
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;
    page.cleanup();
    return canvas.toBuffer("image/png").toString("base64");
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
