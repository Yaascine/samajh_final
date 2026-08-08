/**
 * Connected-component labelling over an ink mask.
 *
 * Explicit stack, not recursion: a dark desk surface produces one component
 * spanning the whole frame, and a recursive flood fill blows the JS stack on
 * exactly the frames a classroom will hand it.
 */

import type { Blob } from "./types";

export interface LabelOptions {
  /** Components smaller than this are discarded during the sweep. */
  minArea?: number;
  /** Safety valve on pathological frames. */
  maxBlobs?: number;
  /**
   * Optional `width * height` map written as `blobIndex + 1`, 0 for background.
   * Without it there is no way to ask "does *this* component own that pixel",
   * which is the only exact test for a corner marker having merged into the
   * printed page border rather than merely sitting next to it.
   */
  labels?: Int32Array;
}

export function findBlobs(
  mask: Uint8Array,
  width: number,
  height: number,
  options: LabelOptions = {},
): Blob[] {
  const minArea = options.minArea ?? 4;
  const maxBlobs = options.maxBlobs ?? 4096;
  const labels = options.labels;

  const visited = new Uint8Array(mask.length);
  const blobs: Blob[] = [];
  const stack = new Int32Array(mask.length);
  // Pixels of the component currently being grown, so it can be labelled only
  // once it is known to survive the minimum-area cut.
  const members: Int32Array | null = labels ? new Int32Array(mask.length) : null;

  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] !== 1 || visited[start] === 1) continue;
    if (blobs.length >= maxBlobs) break;

    let top = 0;
    stack[top++] = start;
    visited[start] = 1;

    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let sumX = 0;
    let sumY = 0;
    let touchesBorder = false;

    while (top > 0) {
      const index = stack[--top]!;
      const x = index % width;
      const y = (index - x) / width;

      if (members) members[area] = index;
      area += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;

      // 8-connectivity: a printed square photographed at an angle has stepped
      // edges, and 4-connectivity splits those steps into separate slivers.
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbour = ny * width + nx;
          if (mask[neighbour] === 1 && visited[neighbour] === 0) {
            visited[neighbour] = 1;
            stack[top++] = neighbour;
          }
        }
      }
    }

    if (area < minArea) continue;

    if (labels && members) {
      const label = blobs.length + 1;
      for (let i = 0; i < area; i += 1) labels[members[i]!] = label;
    }

    blobs.push({
      area,
      minX,
      minY,
      maxX,
      maxY,
      centroid: { x: sumX / area, y: sumY / area },
      touchesBorder,
    });
  }

  return blobs;
}
