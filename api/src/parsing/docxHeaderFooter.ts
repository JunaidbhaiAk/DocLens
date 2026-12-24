import type JSZip from "jszip";

// mammoth ignores word/header*.xml and word/footer*.xml, but letterheads (who sent this), company
// numbers and document references usually live there (TECH-07 F9). Read them straight from the zip.

export interface HeaderFooterLines {
  header: string[];
  footer: string[];
}

const PAGE_FIELD = /\b(PAGE|NUMPAGES|SECTIONPAGES)\b/i;
// A bare page number, "Page 3", "Page 3 of 12", "3 / 12", "- 3 -": not content.
const PAGE_NUMBER_LINE = /^(?:[-–—\s]*\d+[-–—\s]*|(?:page\s+)?\d+\s*(?:of|\/)\s*\d+|page\s+\d+(?:\s*(?:of|\/)\s*\d+)?)$/i;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/**
 * Text lines of one header/footer part: one line per paragraph (and per line break), page-number
 * fields removed. Paragraphs nested in a text box flush the outer paragraph, so nothing is merged
 * or lost.
 */
export function partLines(xml: string): string[] {
  const lines: string[] = [];
  let current = "";
  let skipping = false; // inside the result of a PAGE / NUMPAGES field
  let simpleFieldSkip = false;
  let instruction = "";

  const flush = () => {
    const line = current.replace(/\s+/g, " ").trim();
    current = "";
    if (line && !PAGE_NUMBER_LINE.test(line)) {
      lines.push(line);
    }
  };

  const tag = /<(\/?)w:([A-Za-z]+)\b([^>]*?)(\/?)>/g;
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    const closing = m[1] === "/";
    const name = m[2];
    const attrs = m[3] ?? "";
    const selfClosing = m[4] === "/";
    if (name === "p" || (name === "br" && !closing) || (name === "cr" && !closing)) {
      flush();
    } else if (name === "tab" && !closing) {
      current += " ";
    } else if (name === "noBreakHyphen" && !closing) {
      current += "-";
    } else if (name === "fldSimple") {
      simpleFieldSkip = !closing && !selfClosing && PAGE_FIELD.test(attrs);
    } else if (name === "fldChar") {
      const kind = /w:fldCharType="(\w+)"/.exec(attrs)?.[1];
      if (kind === "begin") {
        instruction = "";
        skipping = false;
      } else if (kind === "separate") {
        skipping = PAGE_FIELD.test(instruction);
      } else if (kind === "end") {
        skipping = false;
      }
    } else if ((name === "t" || name === "instrText") && !closing && !selfClosing) {
      const end = xml.indexOf(`</w:${name}>`, tag.lastIndex);
      const raw = xml.slice(tag.lastIndex, end === -1 ? xml.length : end);
      tag.lastIndex = end === -1 ? xml.length : end;
      if (name === "instrText") {
        instruction += raw;
      } else if (!skipping && !simpleFieldSkip) {
        current += decodeXml(raw);
      }
    }
  }
  flush();
  return lines;
}

/** Header lines and footer lines of the whole document, each distinct line once, in part order. */
export async function readHeaderFooter(zip: JSZip): Promise<HeaderFooterLines> {
  const result: HeaderFooterLines = { header: [], footer: [] };
  const parts = zip
    .file(/^word\/(header|footer)\d*\.xml$/i)
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const seen = new Set<string>();
  for (const part of parts) {
    const kind = /^word\/header/i.test(part.name) ? "header" : "footer";
    for (const line of partLines(await part.async("string"))) {
      // First, even and default headers usually repeat the same lines.
      if (!seen.has(line)) {
        seen.add(line);
        result[kind].push(line);
      }
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Header paragraphs go above the body and footer paragraphs below it (as HTML, so turndown escapes them). */
export function addHeaderFooterHtml(bodyHtml: string, lines: HeaderFooterLines): string {
  const paragraphs = (items: string[]) => items.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  return paragraphs(lines.header) + bodyHtml + paragraphs(lines.footer);
}
