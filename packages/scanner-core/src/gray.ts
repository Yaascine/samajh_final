/**
 * Grayscale buffers and downscaling.
 *
 * Analysis never runs on the camera's native frame. A 1920x1080 frame at 5 Hz
 * is 10 megapixels a second through a connected-component labeller, which on a
 * mid-range Android phone is the difference between a viewfinder and a
 * slideshow. Everything downstream sees `analysisWidth` pixels across.
 */

import type { Gray } from "./types";

export function createGray(width: number, height: number, fill = 255): Gray {
  const data = new Uint8ClampedArray(width * height);
  if (fill !== 0) data.fill(fill);
  return { data, width, height };
}

/** Sample with clamping, so callers need not bounds-check every read. */
export function at(gray: Gray, x: number, y: number): number {
  const cx = x < 0 ? 0 : x >= gray.width ? gray.width - 1 : x;
  const cy = y < 0 ? 0 : y >= gray.height ? gray.height - 1 : y;
  return gray.data[cy * gray.width + cx]!;
}

export function set(gray: Gray, x: number, y: number, value: number): void {
  if (x < 0 || y < 0 || x >= gray.width || y >= gray.height) return;
  gray.data[y * gray.width + x] = value;
}

/** ITU-R BT.601 luma, the same weighting a camera's own preview uses. */
export function grayFromRGBA(rgba: Uint8ClampedArray, width: number, height: number): Gray {
  const data = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < data.length; i += 1, p += 4) {
    data[i] = (rgba[p]! * 299 + rgba[p + 1]! * 587 + rgba[p + 2]! * 114) / 1000;
  }
  return { data, width, height };
}

/**
 * Box-average downscale to a target width.
 *
 * Averaging rather than nearest-neighbour matters here: point sampling a
 * printed corner square down to a tenth of its size drops it entirely on some
 * frames and keeps it on others, which reads to the state machine as a ticket
 * flickering in and out of existence.
 */
export function downscaleTo(src: Gray, targetWidth: number): Gray {
  if (targetWidth >= src.width) return src;

  const scale = src.width / targetWidth;
  const width = targetWidth;
  const height = Math.max(1, Math.round(src.height / scale));
  const data = new Uint8ClampedArray(width * height);

  for (let y = 0; y < height; y += 1) {
    const sy0 = Math.floor(y * scale);
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.floor((y + 1) * scale)));
    for (let x = 0; x < width; x += 1) {
      const sx0 = Math.floor(x * scale);
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.floor((x + 1) * scale)));
      let sum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        const row = sy * src.width;
        for (let sx = sx0; sx < sx1; sx += 1) {
          sum += src.data[row + sx]!;
          count += 1;
        }
      }
      data[y * width + x] = count > 0 ? sum / count : 0;
    }
  }

  return { data, width, height };
}

export function bilinear(gray: Gray, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const p00 = at(gray, x0, y0);
  const p10 = at(gray, x0 + 1, y0);
  const p01 = at(gray, x0, y0 + 1);
  const p11 = at(gray, x0 + 1, y0 + 1);
  return (
    p00 * (1 - fx) * (1 - fy) +
    p10 * fx * (1 - fy) +
    p01 * (1 - fx) * fy +
    p11 * fx * fy
  );
}
