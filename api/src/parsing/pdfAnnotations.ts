export interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const PASSWORD_FIELD_FLAG = 1 << 13;

interface AnnotationLike {
  subtype?: unknown;
  fieldType?: unknown;
  fieldValue?: unknown;
  fieldFlags?: unknown;
  checkBox?: unknown;
  radioButton?: unknown;
  buttonValue?: unknown;
  contentsObj?: unknown;
  contents?: unknown;
  rect?: unknown;
  hidden?: unknown;
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function asText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string").join(", ");
  }
  return "";
}

/** What an annotation prints on the page, or "" when it adds no text (empty, hidden, off). */
function annotationText(a: AnnotationLike): string {
  if (a.hidden === true) {
    return "";
  }
  if (a.subtype === "FreeText") {
    const obj = a.contentsObj;
    const str = typeof obj === "object" && obj !== null ? (obj as { str?: unknown }).str : undefined;
    return typeof str === "string" ? str : asText(a.contents);
  }
  if (a.subtype !== "Widget") {
    return "";
  }
  const flags = typeof a.fieldFlags === "number" ? a.fieldFlags : 0;
  if (a.fieldType === "Tx" || a.fieldType === "Ch") {
    return flags & PASSWORD_FIELD_FLAG ? "" : asText(a.fieldValue);
  }
  if (a.fieldType === "Btn" && (a.checkBox === true || a.radioButton === true)) {
    const value = asText(a.fieldValue);
    const on =
      a.radioButton === true ? value !== "" && value === asText(a.buttonValue) : value !== "" && value !== "Off";
    return on ? "[x]" : "";
  }
  return "";
}

/**
 * Text items for form-field values and free-text notes, which the page's text layer does not
 * contain. Placed at the annotation's rectangle, vertically centred on its box so each value falls
 * on the same line as the label beside it. A value already in the text layer (a flattened form, or
 * an appearance stream pdfjs read) is not added twice.
 */
export function annotationItems(
  annotations: unknown[],
  textHeight: number,
  pageText: string,
): PositionedItem[] {
  const haystack = squash(pageText);
  const items: PositionedItem[] = [];
  for (const raw of annotations) {
    if (typeof raw !== "object" || raw === null) {
      continue;
    }
    const a = raw as AnnotationLike;
    const text = annotationText(a).replace(/\r\n?/g, "\n");
    const rect = Array.isArray(a.rect) ? a.rect : [];
    const [x0, y0, x1, y1] = rect;
    if (text.trim().length === 0 || typeof x0 !== "number" || typeof x1 !== "number" || typeof y0 !== "number" || typeof y1 !== "number") {
      continue;
    }
    if (text !== "[x]" && haystack.includes(squash(text))) {
      continue;
    }
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    const lineGap = textHeight * 1.2;
    const firstBaseline =
      lines.length === 1 ? (y0 + y1) / 2 - textHeight * 0.35 : y1 - textHeight;
    lines.forEach((line, i) => {
      items.push({
        str: line.trim(),
        x: x0 + 2,
        y: firstBaseline - i * lineGap,
        // Capped at the box so a short box (a checkbox) still leaves a gap before the next label.
        width: Math.max(1, Math.min(line.trim().length * textHeight * 0.5, x1 - x0 - 2)),
        height: textHeight,
      });
    });
  }
  return items;
}
