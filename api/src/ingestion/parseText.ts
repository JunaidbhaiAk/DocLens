import type { ParsedDocument } from "./types.js";

export async function parseText(buffer: Buffer): Promise<ParsedDocument> {
  const raw = buffer.toString("utf8");
  const markdown = raw.replace(/^\uFEFF/, "").trim();

  return {
    pageCount: 1,
    pages: [{ page: 1, markdown }],
    parseStats: {
      totalPages: 1,
      visionPages: [],
      fallbackPages: [],
      imagePages: [],
    },
  };
}
