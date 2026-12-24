import type JSZip from "jszip";
import {
  createNumberer,
  readNumberingDefs,
  resolveList,
  styleNumbering,
  type NumberingDefs,
} from "./docxNumbering.js";

// Writes the Word label ("2.1", "(a)") into word/document.xml before mammoth reads it, so mammoth
// emits a plain paragraph or heading with the number in its text instead of a Markdown list that
// restarts at "1." (TECH-07 F11).

interface Splice {
  start: number;
  end: number;
  text: string;
}

interface Span {
  start: number;
  end: number;
}

interface Frame {
  label?: string;
  contentStart: number;
  pPr: (Span & { openLength: number; selfClosed: boolean }) | null;
  numPr?: Span;
}

const NUMBERING_OFF = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>';
const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const attr = (xml: string, tag: string): string | undefined =>
  new RegExp(`<w:${tag}\\b[^>]*?\\bw:val="([^"]*)"`).exec(xml)?.[1];

function labelSplices(frame: Frame, label: string): Splice[] {
  const run = `<w:r><w:t xml:space="preserve">${escapeXml(label)} </w:t></w:r>`;
  const { pPr } = frame;
  const at = (position: number, text: string): Splice => ({ start: position, end: position, text });
  if (frame.numPr && pPr) {
    return [{ ...frame.numPr, text: NUMBERING_OFF }, at(pPr.end, run)];
  }
  if (pPr?.selfClosed) {
    return [{ start: pPr.start, end: pPr.end, text: `<w:pPr>${NUMBERING_OFF}</w:pPr>${run}` }];
  }
  if (pPr) {
    // The numbering came from the paragraph style: switch it off inside the existing pPr.
    return [at(pPr.start + pPr.openLength, NUMBERING_OFF), at(pPr.end, run)];
  }
  return [at(frame.contentStart, `<w:pPr>${NUMBERING_OFF}</w:pPr>${run}`)];
}

/** Index of the </w:pPr> that ends the paragraph's own properties (not one inside w:pPrChange). */
function closeOfPPr(xml: string, from: number): number {
  let close = xml.indexOf("</w:pPr>", from);
  while (close !== -1) {
    const inside = xml.slice(from, close);
    const opened = (inside.match(/<w:pPrChange\b/g) ?? []).length;
    const closed = (inside.match(/<\/w:pPrChange>/g) ?? []).length;
    if (opened <= closed) break;
    close = xml.indexOf("</w:pPr>", close + 1);
  }
  return close;
}

/**
 * document.xml with the resolved label written at the start of each numbered paragraph and that
 * paragraph's list marker turned off. Bullets and anything unresolved are left as they were; the
 * original string is returned when nothing changed.
 */
export function numberDocumentXml(documentXml: string, defs: NumberingDefs): string {
  // mammoth reads mc:Choice only, so the Fallback copy of a drawing must not count twice.
  const xml = documentXml.replace(/<mc:Fallback\b[^>]*?(?:\/>|>[\s\S]*?<\/mc:Fallback>)/g, "");
  const next = createNumberer(defs);
  const splices: Splice[] = [];
  const open: Frame[] = [];

  const tag = /<w:p(?=[\s>/])[^>]*>|<\/w:p>/g;
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    if (m[0] === "</w:p>") {
      const frame = open.pop();
      if (frame?.label === undefined) continue;
      const body = xml.slice(frame.contentStart, m.index);
      // An empty numbered line still counts in Word, but shows (and gets) no label here.
      if (/<w:t\b[^>]*>[^<]+<\/w:t>/.test(body)) {
        splices.push(...labelSplices(frame, frame.label));
      }
      continue;
    }
    if (m[0].endsWith("/>")) continue;

    const contentStart = m.index + m[0].length;
    const frame: Frame = { contentStart, pPr: null };
    open.push(frame);
    const pPrOpen = /^<w:pPr(\s[^>]*?)?(\/?)>/.exec(xml.slice(contentStart, contentStart + 300));
    let pPrXml = "";
    if (pPrOpen) {
      const selfClosed = pPrOpen[2] === "/";
      const close = selfClosed ? -1 : closeOfPPr(xml, contentStart);
      if (!selfClosed && close === -1) continue;
      const end = selfClosed ? contentStart + pPrOpen[0].length : close + "</w:pPr>".length;
      frame.pPr = { start: contentStart, end, openLength: pPrOpen[0].length, selfClosed };
      // The old formatting kept by a tracked change (w:pPrChange) is not the paragraph's own.
      pPrXml = xml.slice(contentStart, end).replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, (m) => " ".repeat(m.length));
    }
    if (/<w:del\b/.test(pPrXml)) continue; // the paragraph mark was deleted in a tracked change

    const numPr = /<w:numPr>[\s\S]*?<\/w:numPr>|<w:numPr\s*\/>/.exec(pPrXml);
    const direct = numPr?.[0] ?? "";
    const styleId = attr(pPrXml, "pStyle");
    const fromStyle = styleNumbering(defs, styleId);
    const numId = attr(direct, "numId") ?? fromStyle.numId;
    if (numId === undefined || numId === "0") continue;
    const list = resolveList(defs, numId);
    const linked = list
      ? [...list.abstract.levels].find(([, level]) => styleId !== undefined && level.pStyle === styleId)?.[0]
      : undefined;
    const ilvl = parseInt(attr(direct, "ilvl") ?? "", 10);
    const level = Number.isFinite(ilvl) ? ilvl : (linked ?? fromStyle.ilvl ?? 0);

    const result = next(numId, level);
    if (result.kind !== "label") continue;
    frame.label = result.label;
    if (numPr && frame.pPr) {
      frame.numPr = { start: frame.pPr.start + numPr.index, end: frame.pPr.start + numPr.index + direct.length };
    }
  }

  if (splices.length === 0) return documentXml;
  let out = xml;
  for (const s of splices.sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, s.start) + s.text + out.slice(s.end);
  }
  return out;
}

/** Rewrites word/document.xml in the zip. False when there is nothing to number or to read. */
export async function applyDocxNumbering(zip: JSZip): Promise<boolean> {
  const numbering = await zip.file("word/numbering.xml")?.async("string");
  const document = await zip.file("word/document.xml")?.async("string");
  if (!numbering || !document) return false;
  const styles = (await zip.file("word/styles.xml")?.async("string")) ?? "";
  const numbered = numberDocumentXml(document, readNumberingDefs(numbering, styles));
  if (numbered === document) return false;
  zip.file("word/document.xml", numbered);
  return true;
}
