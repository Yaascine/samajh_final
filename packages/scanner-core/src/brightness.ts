/**
 * Exposure measurement inside the detected ticket.
 *
 * Three separate numbers rather than one, because they call for three
 * different instructions. A dim room means "turn on the light"; a blown-out
 * frame means "move out of the sun"; a bright *patch* on an otherwise correct
 * exposure is a reflection, and the fix is to tilt the paper. Collapsing these
 * into one "bad lighting" message would leave the teacher guessing.
 */

import { boundingBox, insideQuad, shrinkQuad } from "./geometry";
import type { BrightnessMetrics, Gray, Quad } from "./types";

const INSET = 0.94;
/** At or below this a pixel carries no recoverable detail. */
const DARK_LEVEL = 42;

export function measureBrightness(
  gray: Gray,
  quad: Quad,
  clipLevel: number,
): BrightnessMetrics {
  const region = shrinkQuad(quad, INSET);
  const box = boundingBox(region);

  const minX = Math.max(0, Math.floor(box.minX));
  const minY = Math.max(0, Math.floor(box.minY));
  const maxX = Math.min(gray.width - 1, Math.ceil(box.maxX));
  const maxY = Math.min(gray.height - 1, Math.ceil(box.maxY));

  let sum = 0;
  let dark = 0;
  let clipped = 0;
  let samples = 0;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (!insideQuad(region, x, y)) continue;
      const value = gray.data[y * gray.width + x]!;
      sum += value;
      if (value <= DARK_LEVEL) dark += 1;
      if (value >= clipLevel) clipped += 1;
      samples += 1;
    }
  }

  if (samples === 0) {
    return { meanLuma: 0, darkFraction: 0, clippedFraction: 0, samples: 0 };
  }

  return {
    meanLuma: sum / samples,
    darkFraction: dark / samples,
    clippedFraction: clipped / samples,
    samples,
  };
}
