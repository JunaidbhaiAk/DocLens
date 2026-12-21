// Generates small DOCX packages for the TECH-07 tests: header and footer parts, merged table cells,
// and Word auto-numbering (numbering.xml + styles.xml). Hand-written XML, nothing copied from a
// real document.
import JSZip from "jszip";

export const W_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;

export interface DocxPackage {
  /** Inner XML of w:body (paragraphs, tables). */
  body: string;
  /** Inner XML of each header part, in order (header1.xml, header2.xml, ...). */
  headers?: string[];
  footers?: string[];
  /** Whole w:numbering inner XML (abstractNum and num elements). */
  numbering?: string;
  /** Inner XML of w:styles. */
  styles?: string;
}

export function p(text: string, props = ""): string {
  const pPr = props ? `<w:pPr>${props}</w:pPr>` : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

/** A paragraph in numbered list `numId` at level `ilvl` (direct numPr). */
export function np(numId: number, ilvl: number, text: string, extra = ""): string {
  return p(text, `${extra}<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
}

/** A page-number field in both encodings Word writes: complex field and fldSimple. */
export const PAGE_FIELD_COMPLEX =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
export const NUMPAGES_FIELD_SIMPLE =
  '<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>12</w:t></w:r></w:fldSimple>';

export async function buildDocxPackage(pkg: DocxPackage): Promise<Buffer> {
  const zip = new JSZip();
  const headers = pkg.headers ?? [];
  const footers = pkg.footers ?? [];
  const overrides: string[] = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
  ];
  const rels: string[] = [];
  const refs: string[] = [];

  headers.forEach((inner, i) => {
    zip.file(`word/header${i + 1}.xml`, xml(`<w:hdr ${W_NS}>${inner}</w:hdr>`));
    overrides.push(`<Override PartName="/word/header${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`);
    rels.push(`<Relationship Id="rIdH${i + 1}" Type="${REL}/header" Target="header${i + 1}.xml"/>`);
    refs.push(`<w:headerReference w:type="${i === 0 ? "default" : "even"}" r:id="rIdH${i + 1}"/>`);
  });
  footers.forEach((inner, i) => {
    zip.file(`word/footer${i + 1}.xml`, xml(`<w:ftr ${W_NS}>${inner}</w:ftr>`));
    overrides.push(`<Override PartName="/word/footer${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`);
    rels.push(`<Relationship Id="rIdF${i + 1}" Type="${REL}/footer" Target="footer${i + 1}.xml"/>`);
    refs.push(`<w:footerReference w:type="${i === 0 ? "default" : "even"}" r:id="rIdF${i + 1}"/>`);
  });
  if (pkg.numbering) {
    zip.file("word/numbering.xml", xml(`<w:numbering ${W_NS}>${pkg.numbering}</w:numbering>`));
    overrides.push('<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>');
    rels.push(`<Relationship Id="rIdN" Type="${REL}/numbering" Target="numbering.xml"/>`);
  }
  if (pkg.styles) {
    zip.file("word/styles.xml", xml(`<w:styles ${W_NS}>${pkg.styles}</w:styles>`));
    overrides.push('<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>');
    rels.push(`<Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/>`);
  }

  zip.file(
    "[Content_Types].xml",
    xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`,
    ),
  );
  zip.file(
    "_rels/.rels",
    xml(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
  );
  zip.file(
    "word/_rels/document.xml.rels",
    xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`),
  );
  const sect = refs.length > 0 ? `<w:sectPr>${refs.join("")}</w:sectPr>` : "";
  zip.file("word/document.xml", xml(`<w:document ${W_NS}><w:body>${pkg.body}${sect}</w:body></w:document>`));
  return zip.generateAsync({ type: "nodebuffer" });
}

export interface CellSpec {
  text: string;
  /** Horizontal merge: the cell covers this many grid columns. */
  gridSpan?: number;
  /** Vertical merge: "restart" starts it, "continue" is a covered cell (Word still writes it). */
  vMerge?: "restart" | "continue";
}

/** A table; each row is a list of cells or plain strings. */
export function table(rows: Array<Array<CellSpec | string>>): string {
  const body = rows
    .map((row) => {
      const cells = row
        .map((cell) => {
          const spec = typeof cell === "string" ? { text: cell } : cell;
          const props =
            (spec.gridSpan ? `<w:gridSpan w:val="${spec.gridSpan}"/>` : "") +
            (spec.vMerge === "restart" ? '<w:vMerge w:val="restart"/>' : spec.vMerge === "continue" ? "<w:vMerge/>" : "");
          const content = spec.vMerge === "continue" ? "<w:p/>" : p(spec.text);
          return `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ""}${content}</w:tc>`;
        })
        .join("");
      return `<w:tr>${cells}</w:tr>`;
    })
    .join("");
  return `<w:tbl><w:tblPr/>${body}</w:tbl>`;
}

/** One w:lvl of a list definition. */
export function lvl(ilvl: number, fmt: string, text: string, extra = "", start: number | null = 1): string {
  const startXml = start === null ? "" : `<w:start w:val="${start}"/>`;
  return `<w:lvl w:ilvl="${ilvl}">${startXml}<w:numFmt w:val="${fmt}"/>${extra}<w:lvlText w:val="${text}"/></w:lvl>`;
}

export const abstractNum = (id: number, levels: string[], extra = "") =>
  `<w:abstractNum w:abstractNumId="${id}">${extra}${levels.join("")}</w:abstractNum>`;

/** A list instance; `overrides` are w:lvlOverride elements. */
export const num = (numId: number, abstractId: number, overrides = "") =>
  `<w:num w:numId="${numId}"><w:abstractNumId w:val="${abstractId}"/>${overrides}</w:num>`;

export const startOverride = (ilvl: number, value: number) =>
  `<w:lvlOverride w:ilvl="${ilvl}"><w:startOverride w:val="${value}"/></w:lvlOverride>`;

export const paragraphStyle = (id: string, name: string, pPr = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}</w:style>`;
