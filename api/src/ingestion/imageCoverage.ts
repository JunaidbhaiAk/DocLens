// Fraction of a PDF page covered by drawn raster images, from pdfjs's operator list (TECH-05).
// Pure: no pdfjs I/O, so it is unit-tested with hand-built operator lists.

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

// Apply `first`, then `then` (PDF row-vector convention, same as the `cm` operator).
function multiply(first: Matrix, then: Matrix): Matrix {
  return [
    first[0] * then[0] + first[1] * then[2],
    first[0] * then[1] + first[1] * then[3],
    first[2] * then[0] + first[3] * then[2],
    first[2] * then[1] + first[3] * then[3],
    first[4] * then[0] + first[5] * then[2] + then[4],
    first[4] * then[1] + first[5] * then[3] + then[5],
  ];
}

function toMatrix(value: unknown): Matrix | null {
  if (value === null || typeof value !== "object" || !("length" in value) || value.length !== 6) {
    return null;
  }
  const nums = Array.from(value as ArrayLike<unknown>);
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return null;
  }
  return nums as Matrix;
}

// Area of the unit square's bounding box after `m`, clipped to the view box.
function clippedUnitSquareArea(m: Matrix, view: readonly number[]): number {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ] as const) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  const left = Math.max(Math.min(...xs), view[0] ?? 0);
  const right = Math.min(Math.max(...xs), view[2] ?? 0);
  const bottom = Math.max(Math.min(...ys), view[1] ?? 0);
  const top = Math.min(Math.max(...ys), view[3] ?? 0);
  return right > left && top > bottom ? (right - left) * (top - bottom) : 0;
}

/**
 * `fnArray` / `argsArray` come from `page.getOperatorList()`, `ops` is pdfjs's `OPS` enum and
 * `viewBox` is `page.view`. Returns 0..1. Overlapping or tiled images are summed, then capped at 1.
 *
 * The CTM is tracked through save/restore/transform and form XObjects. `beginGroup`/`endGroup` only
 * save/restore: pdfjs emits the form's matrix again in `paintFormXObjectBegin`, so applying
 * `group.matrix` as well would count it twice. `paintSolidColorImageMask` is a fill, not an image.
 */
export function imageCoverage(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  ops: Readonly<Record<string, number>>,
  viewBox: readonly number[],
): number {
  const pageArea = ((viewBox[2] ?? 0) - (viewBox[0] ?? 0)) * ((viewBox[3] ?? 0) - (viewBox[1] ?? 0));
  if (!(pageArea > 0)) {
    return 0;
  }

  let ctm = IDENTITY;
  const stack: Matrix[] = [];
  let covered = 0;

  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    const args = argsArray[i];
    switch (op) {
      case ops.save:
      case ops.beginGroup:
        stack.push(ctm);
        break;
      case ops.restore:
      case ops.endGroup:
      case ops.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm;
        break;
      case ops.transform: {
        const m = toMatrix(args);
        if (m) ctm = multiply(m, ctm);
        break;
      }
      case ops.paintFormXObjectBegin: {
        stack.push(ctm);
        const m = toMatrix(Array.isArray(args) ? args[0] : null);
        if (m) ctm = multiply(m, ctm);
        break;
      }
      case ops.paintImageXObject:
      case ops.paintInlineImageXObject:
      case ops.paintImageMaskXObject:
        covered += clippedUnitSquareArea(ctm, viewBox);
        break;
      case ops.paintImageXObjectRepeat: {
        // args: [objId, scaleX, scaleY, positions]; each position is an x,y pair.
        const [, scaleX, scaleY, positions] = Array.isArray(args) ? args : [];
        if (typeof scaleX !== "number" || typeof scaleY !== "number" || !Array.isArray(positions)) {
          break;
        }
        for (let p = 0; p + 1 < positions.length; p += 2) {
          const x = positions[p];
          const y = positions[p + 1];
          if (typeof x === "number" && typeof y === "number") {
            covered += clippedUnitSquareArea(multiply([scaleX, 0, 0, scaleY, x, y], ctm), viewBox);
          }
        }
        break;
      }
      default:
        break;
    }
  }
  return Math.min(1, covered / pageArea);
}
