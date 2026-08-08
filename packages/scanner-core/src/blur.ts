/**
 * Focus measurement: variance of the Laplacian.
 *
 * Measured inside the detected ticket rather than over the whole frame. A
 * cluttered desk is full of sharp edges and will happily report a crisp frame
 * while the one piece of paper that matters is smeared — the number has to
 * describe the thing being photographed, not its surroundings.
 */

import { boundingBox, insideQuad, shrinkQuad } from "./geometry";
import type { BlurMetrics, Gray, Quad } from "./types";

/** Fraction of the ticket sampled; keeps the printed border out of the sum. */
const INSET = 0.94;

export function measureBlur(gray: Gray, quad: Quad): BlurMetrics {
  const region = shrinkQuad(quad, INSET);
  const box = boundingBox(region);

  const minX = Math.max(1, Math.floor(box.minX));
  const minY = Math.max(1, Math.floor(box.minY));
  const maxX = Math.min(gray.width - 2, Math.ceil(box.maxX));
  const maxY = Math.min(gray.height - 2, Math.ceil(box.maxY));

  let sum = 0;
  let sumSquares = 0;
  let samples = 0;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (!insideQuad(region, x, y)) continue;
      const i = y * gray.width + x;
      // 4-neighbour Laplacian.
      const response =
        gray.data[i - gray.width]! +
        gray.data[i + gray.width]! +
        gray.data[i - 1]! +
        gray.data[i + 1]! -
        4 * gray.data[i]!;
      sum += response;
      sumSquares += response * response;
      samples += 1;
    }
  }

  if (samples === 0) return { variance: 0, samples: 0 };
  const mean = sum / samples;
  return { variance: Math.max(0, sumSquares / samples - mean * mean), samples };
}
