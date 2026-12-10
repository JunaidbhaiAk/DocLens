import mammoth from "mammoth";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { IngestionError, type ParsedDocument } from "./types.js";

export async function parseDocx(filePath: string): Promise<ParsedDocument> {
  try {
    const result = await mammoth.convertToHtml({ path: filePath });
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
    });
    turndown.use(gfm);

    const markdown = turndown.turndown(result.value).trim();
    return {
      pageCount: null,
      pages: [{ page: null, markdown }],
      parseStats: {
        totalPages: null,
        visionPages: [],
        fallbackPages: [],
      },
    };
  } catch {
    throw new IngestionError("PARSE_FAILED", "Could not read this DOCX file.");
  }
}
