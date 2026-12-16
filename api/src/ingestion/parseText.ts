import { readFile } from "node:fs/promises";
import type { ParsedDocument } from "./types.js";

export async function parseText(filePath: string): Promise<ParsedDocument> {
  const raw = await readFile(filePath, "utf8");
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
