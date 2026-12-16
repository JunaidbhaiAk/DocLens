import mammoth from "mammoth";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { IngestionError, type ParsedDocument } from "./types.js";

function normalizeDocxHtmlTables(html: string): string {
  return html.replace(/<table>[\s\S]*?<\/table>/gi, (tableHtml) => {
    const flatCells = tableHtml.replace(
      /<(td|th)([^>]*)>([\s\S]*?)<\/(td|th)>/gi,
      (_cell, tag: string, attrs: string, inner: string) => {
        const cleaned = inner
          .replace(/<\/p>\s*<p>/gi, " ")
          .replace(/<\/?p>/gi, "")
          .trim();
        return `<${tag}${attrs}>${cleaned}</${tag}>`;
      },
    );

    if (/<thead[\s>]/i.test(flatCells) || /<th[\s>]/i.test(flatCells)) {
      return flatCells;
    }

    return flatCells.replace(
      /<tr>([\s\S]*?)<\/tr>/i,
      (_row, inner: string) =>
        `<thead><tr>${inner.replace(/<td(\b[^>]*)>/gi, "<th$1>").replace(/<\/td>/gi, "</th>")}</tr></thead>`,
    );
  });
}

export async function parseDocx(filePath: string): Promise<ParsedDocument> {
  try {
    const result = await mammoth.convertToHtml({ path: filePath });
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
    });
    turndown.use(gfm);

    const normalizedHtml = normalizeDocxHtmlTables(result.value);
    const markdown = turndown.turndown(normalizedHtml).trim();
    return {
      pageCount: null,
      pages: [{ page: null, markdown }],
      parseStats: {
        totalPages: null,
        visionPages: [],
        fallbackPages: [],
        imagePages: [],
      },
    };
  } catch {
    throw new IngestionError("PARSE_FAILED", "Could not read this DOCX file.");
  }
}
