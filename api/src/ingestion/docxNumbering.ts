import type JSZip from "jszip";
import { decodeXml } from "./docxHeaderFooter.js";

// Word auto-numbering is not in the text: "2.1" is computed from word/numbering.xml and the order of
// the paragraphs, and mammoth turns it into a Markdown list that restarts at "1." (TECH-07 F11).
// This pass computes the label Word would show and writes it into the paragraph, in
// word/document.xml before mammoth reads it. Anything it cannot resolve is left exactly as it was:
// it never invents a number.

interface Level {
  start?: number;
  fmt?: string;
  text?: string;
  isLgl?: boolean;
  pStyle?: string;
}

interface AbstractNum {
  levels: Map<number, Level>;
  numStyleLink?: string;
  /** w:lvlRestart changes when a level restarts; not modelled, so these lists are left alone. */
  unsupported: boolean;
}

interface Num {
  abstractId: string;
  startOverrides: Map<number, number>;
  levelOverrides: Map<number, Level>;
}

interface StyleNumbering {
  basedOn?: string;
  numId?: string;
  ilvl?: number;
}

export interface NumberingDefs {
  abstracts: Map<string, AbstractNum>;
  nums: Map<string, Num>;
  styles: Map<string, StyleNumbering>;
}

const attr = (xml: string, tag: string): string | undefined =>
  new RegExp(`<w:${tag}\\b[^>]*?\\bw:val="([^"]*)"`).exec(xml)?.[1];

const int = (value: string | undefined): number | undefined => {
  const n = value === undefined ? NaN : parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
};

function readLevel(xml: string): Level {
  const isLgl = /<w:isLgl\b(?![^>]*\bw:val="(?:0|false|off)")/.test(xml);
  return {
    start: int(attr(xml, "start")),
    fmt: attr(xml, "numFmt"),
    text: attr(xml, "lvlText"),
    isLgl,
    pStyle: attr(xml, "pStyle"),
  };
}

const levelBlock = () => /<w:lvl\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:lvl>)/g;

export function readNumberingDefs(numberingXml: string, stylesXml: string): NumberingDefs {
  const abstracts = new Map<string, AbstractNum>();
  for (const m of numberingXml.matchAll(/<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/g)) {
    const id = /w:abstractNumId="([^"]*)"/.exec(m[1] ?? "")?.[1];
    const body = m[2] ?? "";
    if (id === undefined) continue;
    const levels = new Map<number, Level>();
    for (const lvl of body.matchAll(levelBlock())) {
      const index = int(/w:ilvl="(\d+)"/.exec(lvl[1] ?? "")?.[1]);
      if (index !== undefined) levels.set(index, readLevel(lvl[2] ?? ""));
    }
    abstracts.set(id, {
      levels,
      numStyleLink: attr(body, "numStyleLink"),
      unsupported: /<w:lvlRestart\b/.test(body),
    });
  }

  const nums = new Map<string, Num>();
  for (const m of numberingXml.matchAll(/<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/g)) {
    const numId = /w:numId="([^"]*)"/.exec(m[1] ?? "")?.[1];
    const body = m[2] ?? "";
    const abstractId = attr(body, "abstractNumId");
    if (numId === undefined || abstractId === undefined) continue;
    const startOverrides = new Map<number, number>();
    const levelOverrides = new Map<number, Level>();
    for (const o of body.matchAll(/<w:lvlOverride\b([^>]*)>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const index = int(/w:ilvl="(\d+)"/.exec(o[1] ?? "")?.[1]);
      if (index === undefined) continue;
      const inner = o[2] ?? "";
      const start = int(attr(inner.replace(levelBlock(), ""), "startOverride"));
      if (start !== undefined) startOverrides.set(index, start);
      const full = levelBlock().exec(inner);
      if (full) levelOverrides.set(index, readLevel(full[2] ?? ""));
    }
    nums.set(numId, { abstractId, startOverrides, levelOverrides });
  }

  const styles = new Map<string, StyleNumbering>();
  for (const m of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = /w:styleId="([^"]*)"/.exec(m[1] ?? "")?.[1];
    if (id === undefined) continue;
    const body = m[2] ?? "";
    const numPr = /<w:numPr>([\s\S]*?)<\/w:numPr>/.exec(body)?.[1] ?? "";
    styles.set(id, { basedOn: attr(body, "basedOn"), numId: attr(numPr, "numId"), ilvl: int(attr(numPr, "ilvl")) });
  }
  return { abstracts, nums, styles };
}

export function styleNumbering(defs: NumberingDefs, styleId: string | undefined): StyleNumbering {
  const found: StyleNumbering = {};
  let id = styleId;
  for (let depth = 0; id !== undefined && depth < 10; depth++) {
    const style = defs.styles.get(id);
    if (!style) break;
    found.numId ??= style.numId;
    found.ilvl ??= style.ilvl;
    id = style.basedOn;
  }
  return found;
}

const ROMAN: Array<[number, string]> = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
  [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];

/** The number as Word prints it for this format, or null for a format we do not model. */
export function formatNumber(n: number, fmt: string | undefined): string | null {
  if (!Number.isInteger(n) || n < 0) return null;
  switch (fmt) {
    case "decimal":
      return String(n);
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "lowerLetter":
    case "upperLetter": {
      if (n < 1) return null;
      // Word repeats the letter after z: aa, bb, cc.
      const letter = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
      return fmt === "upperLetter" ? letter.toUpperCase() : letter;
    }
    case "lowerRoman":
    case "upperRoman": {
      if (n < 1 || n >= 4000) return null;
      let rest = n;
      let out = "";
      for (const [value, symbol] of ROMAN) {
        while (rest >= value) {
          out += symbol;
          rest -= value;
        }
      }
      return fmt === "upperRoman" ? out.toUpperCase() : out;
    }
    default:
      return null;
  }
}

export interface ResolvedList {
  abstractId: string;
  abstract: AbstractNum;
  num: Num;
}

export function resolveList(defs: NumberingDefs, numId: string): ResolvedList | null {
  const seen = new Set<string>();
  let id = numId;
  // A list that only links to a numbering style (w:numStyleLink) borrows that style's list.
  for (let depth = 0; depth < 5 && !seen.has(id); depth++) {
    seen.add(id);
    const num = defs.nums.get(id);
    const abstract = num ? defs.abstracts.get(num.abstractId) : undefined;
    if (!num || !abstract) return null;
    if (!abstract.numStyleLink) return { abstractId: num.abstractId, abstract, num };
    const linked = defs.styles.get(abstract.numStyleLink)?.numId;
    if (linked === undefined) return null;
    id = linked;
  }
  return null;
}

function effectiveLevel(list: ResolvedList, ilvl: number): Level | undefined {
  const base = list.abstract.levels.get(ilvl);
  const over = list.num.levelOverrides.get(ilvl);
  if (!base && !over) return undefined;
  return {
    start: over?.start ?? base?.start,
    fmt: over?.fmt ?? base?.fmt,
    text: over?.text ?? base?.text,
    isLgl: over?.isLgl || base?.isLgl,
    pStyle: base?.pStyle,
  };
}

export type Numbered = { kind: "label"; label: string } | { kind: "bullet" } | { kind: "unresolved" };

/**
 * Counters in document order. Word counts per list definition (w:abstractNum): two w:num entries
 * that point at the same definition continue one sequence unless the second restarts it with a
 * start override, so counters are keyed by the definition.
 */
export function createNumberer(defs: NumberingDefs) {
  const counters = new Map<string, Array<number | undefined>>();
  const started = new Set<string>();

  return function next(numId: string, ilvl: number): Numbered {
    const list = resolveList(defs, numId);
    if (!list || list.abstract.unsupported) return { kind: "unresolved" };
    const level = effectiveLevel(list, ilvl);
    if (!level) return { kind: "unresolved" };

    const values = counters.get(list.abstractId) ?? [];
    counters.set(list.abstractId, values);
    const startKey = `${numId}:${ilvl}`;
    const override = list.num.startOverrides.get(ilvl);
    const firstUse = !started.has(startKey);
    started.add(startKey);
    const start = firstUse && override !== undefined ? override : level.start;
    const previous = values[ilvl];
    values[ilvl] = previous === undefined || (firstUse && override !== undefined) ? (start ?? 1) : previous + 1;
    values.length = ilvl + 1; // a shallower item restarts every deeper level

    if (level.fmt === "bullet") return { kind: "bullet" };
    if (level.start === undefined && override === undefined) return { kind: "unresolved" };
    const template = level.text === undefined ? "" : decodeXml(level.text);
    if (!template.includes("%")) return { kind: "unresolved" };

    let ok = true;
    const label = template.replace(/%([1-9])/g, (_m, digit: string) => {
      const at = Number(digit) - 1;
      const referenced = effectiveLevel(list, at);
      const value = values[at] ?? referenced?.start;
      const fmt = level.isLgl && at !== ilvl ? "decimal" : referenced?.fmt;
      const text = value === undefined ? null : formatNumber(value, fmt);
      if (text === null) ok = false;
      return text ?? "";
    });
    return ok && label.trim() ? { kind: "label", label: label.trim() } : { kind: "unresolved" };
  };
}
