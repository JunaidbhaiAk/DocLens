// The parser process: one request, one answer, then it exits (parserProcess.ts starts it).
// It must never import env, the logger, Prisma or anything in lib/: it holds no secrets.
import { IngestionError } from "../ingestion/types.js";
import type { ParserResults, WireRequest } from "./requests.js";

// Each parser is imported on demand: a request pays only for its own, and only `render` may load canvas.
async function parse(request: WireRequest): Promise<ParserResults[WireRequest["op"]]> {
  const file = Buffer.from(request.file, "base64");
  if (request.op === "pdf") {
    const { extractPdf } = await import("./extractPdf.js");
    return extractPdf(file, request);
  }
  if (request.op === "docx") {
    const { extractDocx } = await import("./extractDocx.js");
    return extractDocx(file, request.maxImages);
  }
  const { renderPdfPageToPng } = await import("./renderPage.js");
  return { png: await renderPdfPageToPng(file, request.pageIndex) };
}

async function answer(request: WireRequest): Promise<unknown> {
  try {
    const result = await parse(request);
    return { ok: true, result, peakMb: Math.round(process.resourceUsage().maxRSS / 1024) };
  } catch (err) {
    // Anything unexpected ends the process, and the parent reports the file as unreadable.
    if (!(err instanceof IngestionError)) throw err;
    return { ok: false, error: { code: err.code, message: err.message } };
  }
}

process.once("message", (request: WireRequest) => {
  void answer(request).then((reply) => process.send?.(reply, () => process.disconnect?.()));
});
