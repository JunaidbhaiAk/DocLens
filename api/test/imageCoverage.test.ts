import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { imageCoverage } from "../src/ingestion/imageCoverage.js";

type Op = [number, unknown];
const PAGE = [0, 0, 600, 800] as const;

function coverage(list: Op[], view: readonly number[] = PAGE): number {
  return imageCoverage(
    list.map(([fn]) => fn),
    list.map(([, args]) => args),
    OPS,
    view,
  );
}

// Image drawn the way a PDF `w 0 0 h x y cm /Im Do` does it.
const draw = (w: number, h: number, x: number, y: number, op = OPS.paintImageXObject): Op[] => [
  [OPS.save, null],
  [OPS.transform, [w, 0, 0, h, x, y]],
  [op, ["img_1", 100, 100]],
  [OPS.restore, null],
];

describe("TECH-05 imageCoverage", () => {
  it("one full-page image is about 1.0", () => {
    expect(coverage(draw(600, 800, 0, 0))).toBeCloseTo(1, 5);
  });

  it("a small logo is below 0.05", () => {
    expect(coverage(draw(60, 40, 20, 740))).toBeLessThan(0.05);
  });

  it("an image inside a form XObject with a scaling matrix gets the scaled area", () => {
    // Form matrix scales by 2; the image inside is 150x200 in form space -> 300x400 on the page.
    const list: Op[] = [
      [OPS.save, null],
      [OPS.paintFormXObjectBegin, [[2, 0, 0, 2, 0, 0], [0, 0, 300, 400]]],
      [OPS.save, null],
      [OPS.transform, [150, 0, 0, 200, 0, 0]],
      [OPS.paintImageXObject, ["img_1", 10, 10]],
      [OPS.restore, null],
      [OPS.paintFormXObjectEnd, []],
      [OPS.restore, null],
    ];
    expect(coverage(list)).toBeCloseTo((300 * 400) / (600 * 800), 5);
  });

  it("a form wrapped in a transparency group is not scaled twice", () => {
    // pdfjs emits beginGroup (carrying the form matrix) and then paintFormXObjectBegin (same matrix).
    const matrix = [2, 0, 0, 2, 0, 0];
    const list: Op[] = [
      [OPS.beginGroup, [{ matrix, bbox: [0, 0, 300, 400] }]],
      [OPS.paintFormXObjectBegin, [matrix, null]],
      [OPS.transform, [150, 0, 0, 200, 0, 0]],
      [OPS.paintImageXObject, ["img_1", 10, 10]],
      [OPS.paintFormXObjectEnd, []],
      [OPS.endGroup, [{ matrix }]],
    ];
    expect(coverage(list)).toBeCloseTo(0.25, 5);
  });

  it("a form with a null matrix leaves the CTM alone and form end restores it", () => {
    const list: Op[] = [
      [OPS.paintFormXObjectBegin, [null, null]],
      [OPS.transform, [600, 0, 0, 800, 0, 0]],
      [OPS.paintFormXObjectEnd, []],
      // After the form the CTM is identity again: a unit-size image covers nothing.
      [OPS.paintImageXObject, ["img_1", 10, 10]],
    ];
    expect(coverage(list)).toBeLessThan(0.0001);
  });

  it("save/restore isolates the transform", () => {
    // The second image is drawn after restore, under the identity CTM: a 1x1 pt square, not 300x400.
    const list: Op[] = [...draw(300, 400, 0, 0), [OPS.paintImageXObject, ["img_2", 1, 1]]];
    expect(coverage(list)).toBeCloseTo(0.25 + 1 / (600 * 800), 6);
  });

  it("overlapping or tiled strips are capped at 1.0", () => {
    const strips: Op[] = [];
    for (let i = 0; i < 6; i++) {
      strips.push(...draw(600, 400, 0, i * 100));
    }
    expect(coverage(strips)).toBe(1);
  });

  it("a rotated image counts its bounding box", () => {
    // 45 degree rotation of a 200x200 square: bounding box is (200*sqrt2)^2 = 80000.
    const c = Math.SQRT1_2 * 200;
    const list: Op[] = [
      [OPS.transform, [c, c, -c, c, 300, 100]],
      [OPS.paintImageXObject, ["img_1", 10, 10]],
    ];
    expect(coverage(list)).toBeCloseTo(80000 / (600 * 800), 5);
  });

  it("paintSolidColorImageMask is ignored", () => {
    expect(coverage(draw(600, 800, 0, 0, OPS.paintSolidColorImageMask))).toBe(0);
  });

  it("inline images and image masks count", () => {
    expect(coverage(draw(600, 800, 0, 0, OPS.paintInlineImageXObject))).toBeCloseTo(1, 5);
    expect(coverage(draw(600, 400, 0, 0, OPS.paintImageMaskXObject))).toBeCloseTo(0.5, 5);
  });

  it("paintImageXObjectRepeat counts every repeat", () => {
    const list: Op[] = [[OPS.paintImageXObjectRepeat, ["img_1", 300, 200, [0, 0, 300, 0, 0, 200, 300, 200]]]];
    expect(coverage(list)).toBeCloseTo(0.5, 5);
  });

  it("clips to the view box and honours a non-zero view origin", () => {
    // Half of the image hangs off the right edge.
    expect(coverage(draw(600, 800, 300, 0))).toBeCloseTo(0.5, 5);
    const offset = [100, 100, 700, 900] as const;
    expect(coverage(draw(600, 800, 100, 100), offset)).toBeCloseTo(1, 5);
  });

  it("returns 0 for a page with no images or an empty view box", () => {
    expect(coverage([[OPS.save, null], [OPS.restore, null]])).toBe(0);
    expect(coverage(draw(600, 800, 0, 0), [0, 0, 0, 0])).toBe(0);
  });
});
