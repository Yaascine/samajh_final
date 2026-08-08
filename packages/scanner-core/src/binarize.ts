/**
 * Global thresholding.
 *
 * Otsu is enough here because the thing being separated is not the handwriting
 * — it is four solid printed squares on white paper, which is close to the
 * bimodal histogram Otsu assumes. Handwriting legibility is the backend's
 * problem, at full resolution, after perspective correction.
 */

import type { Gray } from "./types";

export function histogram(gray: Gray): Uint32Array {
  const counts = new Uint32Array(256);
  for (let i = 0; i < gray.data.length; i += 1) {
    counts[gray.data[i]!] = counts[gray.data[i]!]! + 1;
  }
  return counts;
}

/**
 * Otsu's threshold. Pixels at or below it are ink.
 *
 * The boundary is inclusive because Otsu returns a level that *belongs to* the
 * dark class. With a strict `<`, a synthetic frame whose ink is all one value
 * lands exactly on the returned level and binarises to nothing at all — the
 * markers vanish and the scanner reports an empty desk.
 */
export function otsuThreshold(gray: Gray): number {
  const counts = histogram(gray);
  const total = gray.data.length;
  if (total === 0) return 128;

  let sum = 0;
  for (let t = 0; t < 256; t += 1) sum += t * counts[t]!;

  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let bestVariance = -1;

  for (let t = 0; t < 256; t += 1) {
    weightBackground += counts[t]!;
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;

    sumBackground += t * counts[t]!;
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;

    if (variance > bestVariance) {
      bestVariance = variance;
      best = t;
    }
  }

  return best;
}

/**
 * 1 where the pixel is ink, 0 where it is paper.
 *
 * A `Uint8Array` rather than a bitset: the labeller reads it once per pixel and
 * the branch-free byte compare is measurably faster than unpacking bits at the
 * frame sizes involved.
 */
export function binarize(gray: Gray, threshold: number): Uint8Array {
  const mask = new Uint8Array(gray.data.length);
  for (let i = 0; i < mask.length; i += 1) {
    mask[i] = gray.data[i]! <= threshold ? 1 : 0;
  }
  return mask;
}
