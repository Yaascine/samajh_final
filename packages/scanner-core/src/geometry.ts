/**
 * Quadrilateral geometry in analysis-frame pixel coordinates.
 *
 * Corner order is always template order — tl, tr, br, bl as printed — so a
 * "top edge" means the top edge of the *ticket*, not of the photograph.
 */

import type { Homography, PerspectiveMetrics, Point, Quad } from "./types";

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function centroid(points: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  const n = points.length || 1;
  return { x: x / n, y: y / n };
}

/** Shoelace area. Always positive, whichever way the quad winds. */
export function quadArea(quad: Quad): number {
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Mean of the two diagonals — the natural scale for "how much did it move". */
export function quadDiagonal(quad: Quad): number {
  return (distance(quad[0], quad[2]) + distance(quad[1], quad[3])) / 2;
}

/**
 * Largest single-corner displacement between two observations, expressed as a
 * fraction of the quad's diagonal.
 *
 * Normalising by the diagonal is what makes one stability threshold work at
 * both arm's length and close up: 3 px of jitter on a ticket filling the frame
 * is steady, while the same 3 px on a distant ticket is not.
 */
export function maxCornerMotion(a: Quad, b: Quad): number {
  const scale = (quadDiagonal(a) + quadDiagonal(b)) / 2;
  if (scale <= 0) return Number.POSITIVE_INFINITY;
  let worst = 0;
  for (let i = 0; i < 4; i += 1) {
    worst = Math.max(worst, distance(a[i]!, b[i]!));
  }
  return worst / scale;
}

/** Signed shoelace sum. Positive means clockwise on screen (y grows down). */
function signedArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * Put four unordered points into template order: tl, tr, br, bl.
 *
 * Sorting by angle around the centroid gives a cyclic order that survives
 * perspective — the naive "smallest x+y is top-left, largest is bottom-right"
 * rule silently mislabels a ticket rotated past about 45 degrees, and a
 * mislabelled corner set produces a homography that maps every crop region to
 * the wrong part of the page.
 */
export function orderCorners(input: readonly Point[]): Quad | null {
  if (input.length !== 4) return null;

  const c = centroid(input);
  const byAngle = [...input].sort(
    (a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x),
  );
  const cycle = signedArea(byAngle) < 0 ? [...byAngle].reverse() : byAngle;

  // Anchor on the corner nearest the frame origin. With the winding already
  // fixed, that corner plus clockwise order is exactly tl, tr, br, bl.
  let anchor = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 4; i += 1) {
    const p = cycle[i]!;
    const score = p.x + p.y;
    if (score < best) {
      best = score;
      anchor = i;
    }
  }

  return [
    cycle[anchor]!,
    cycle[(anchor + 1) % 4]!,
    cycle[(anchor + 2) % 4]!,
    cycle[(anchor + 3) % 4]!,
  ];
}

/** A self-intersecting or dented quad is never a photographed rectangle. */
export function isConvex(quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const c = quad[(i + 2) % 4]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross === 0) continue;
    const current = cross > 0 ? 1 : -1;
    if (sign === 0) sign = current;
    else if (sign !== current) return false;
  }
  return sign !== 0;
}

/** Point-in-convex-quad by consistent edge cross-product sign. */
export function insideQuad(quad: Quad, x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (cross === 0) continue;
    const current = cross > 0 ? 1 : -1;
    if (sign === 0) sign = current;
    else if (sign !== current) return false;
  }
  return true;
}

/**
 * Pull a quad in toward its centre.
 *
 * Quality metrics are measured on a shrunken quad so the printed border and
 * the desk beyond it stay out of the statistics — a dark desk just outside the
 * page would otherwise register as "the paper is underexposed".
 */
export function shrinkQuad(quad: Quad, factor: number): Quad {
  const c = centroid(quad);
  return quad.map((p) => ({
    x: c.x + (p.x - c.x) * factor,
    y: c.y + (p.y - c.y) * factor,
  })) as unknown as Quad;
}

export function boundingBox(quad: Quad): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of quad) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function perspectiveMetrics(quad: Quad): PerspectiveMetrics {
  const top = distance(quad[0], quad[1]);
  const right = distance(quad[1], quad[2]);
  const bottom = distance(quad[2], quad[3]);
  const left = distance(quad[3], quad[0]);

  let maxCornerDeviationDeg = 0;
  for (let i = 0; i < 4; i += 1) {
    const prev = quad[(i + 3) % 4]!;
    const here = quad[i]!;
    const next = quad[(i + 1) % 4]!;
    const ax = prev.x - here.x;
    const ay = prev.y - here.y;
    const bx = next.x - here.x;
    const by = next.y - here.y;
    const magnitude = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (magnitude === 0) continue;
    const cos = Math.min(1, Math.max(-1, (ax * bx + ay * by) / magnitude));
    const deg = (Math.acos(cos) * 180) / Math.PI;
    maxCornerDeviationDeg = Math.max(maxCornerDeviationDeg, Math.abs(deg - 90));
  }

  const ratio = (a: number, b: number) => (Math.max(a, b) === 0 ? 0 : Math.min(a, b) / Math.max(a, b));
  const meanWidth = (top + bottom) / 2;
  const meanHeight = (left + right) / 2;

  return {
    maxCornerDeviationDeg,
    horizontalSymmetry: ratio(top, bottom),
    verticalSymmetry: ratio(left, right),
    aspect: meanHeight === 0 ? 0 : meanWidth / meanHeight,
  };
}

/** Gaussian elimination with partial pivoting. Returns null if singular. */
function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]!]);

  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![col]!) < 1e-10) return null;
    if (pivot !== col) {
      const tmp = a[pivot]!;
      a[pivot] = a[col]!;
      a[col] = tmp;
    }

    const pivotRow = a[col]!;
    const pivotValue = pivotRow[col]!;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row]![col]! / pivotValue;
      if (factor === 0) continue;
      for (let k = col; k <= n; k += 1) {
        a[row]![k] = a[row]![k]! - factor * pivotRow[k]!;
      }
    }
  }

  return a.map((row, i) => row[n]! / row[i]!);
}

/**
 * Homography mapping four source points onto four destination points.
 *
 * Direct linear transform with h8 pinned to 1. Four correspondences give eight
 * equations for eight unknowns, so this is an exact solve rather than a fit.
 */
export function homographyFromPoints(
  src: readonly Point[],
  dst: readonly Point[],
): Homography | null {
  if (src.length !== 4 || dst.length !== 4) return null;

  const matrix: number[][] = [];
  const rhs: number[] = [];

  for (let i = 0; i < 4; i += 1) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }

  const h = solveLinearSystem(matrix, rhs);
  if (!h || h.some((value) => !Number.isFinite(value))) return null;

  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

/**
 * Rescale a homography's output space.
 *
 * Detection runs on a downscaled frame, but hashing and cropping happen on the
 * full-resolution capture. Rather than solving a second homography from
 * corners that were only ever measured at analysis resolution, the existing
 * solution is pushed through the scale change — which is exact, since the two
 * frames differ by nothing but a scale.
 */
export function scaleHomography(h: Homography, sx: number, sy: number): Homography {
  return [
    h[0] * sx, h[1] * sx, h[2] * sx,
    h[3] * sy, h[4] * sy, h[5] * sy,
    h[6], h[7], h[8],
  ];
}

export function applyHomography(h: Homography, point: Point): Point {
  const w = h[6] * point.x + h[7] * point.y + h[8];
  if (w === 0) return { x: Number.NaN, y: Number.NaN };
  return {
    x: (h[0] * point.x + h[1] * point.y + h[2]) / w,
    y: (h[3] * point.x + h[4] * point.y + h[5]) / w,
  };
}
