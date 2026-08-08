/**
 * Compression policy for captured tickets.
 *
 * PRD §2 caps an upload at 150 KB. The ladder gives away *quality* before it
 * gives away *resolution*, because the thing being photographed is a child's
 * pencil working: WebP artefacts leave strokes readable, whereas halving the
 * pixel count can turn a 2 from a 7 — and the vision model downstream has no
 * way to know it was handed a degraded crop.
 *
 * Scaling only enters the ladder once quality alone has failed, and never
 * drops past 0.6, which keeps a 1600 px capture above 950 px on its long edge.
 */

export interface EncodeStep {
  /** WebP quality, 0..1. */
  quality: number;
  /** Multiplier on the capture's long edge. */
  scale: number;
}

export const ENCODE_LADDER: readonly EncodeStep[] = [
  { quality: 0.82, scale: 1 },
  { quality: 0.7, scale: 1 },
  { quality: 0.6, scale: 1 },
  { quality: 0.55, scale: 0.85 },
  { quality: 0.5, scale: 0.75 },
  { quality: 0.45, scale: 0.6 },
];

/** The next thing to try, or null when the ladder is exhausted. */
export function nextEncodeStep(attempt: number): EncodeStep | null {
  return ENCODE_LADDER[attempt] ?? null;
}

/**
 * Output dimensions for a capture: long edge clamped, aspect preserved.
 */
export function captureDimensions(
  sourceWidth: number,
  sourceHeight: number,
  longEdge: number,
  scale = 1,
): { width: number; height: number } {
  const longest = Math.max(sourceWidth, sourceHeight);
  if (longest === 0) return { width: 0, height: 0 };
  const factor = Math.min(1, (longEdge * scale) / longest);
  return {
    width: Math.max(1, Math.round(sourceWidth * factor)),
    height: Math.max(1, Math.round(sourceHeight * factor)),
  };
}
