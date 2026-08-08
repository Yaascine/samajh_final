"use client";

import { ENCODE_LADDER, captureDimensions } from "@samajh/scanner-core";

export interface EncodedCapture {
  blob: Blob;
  width: number;
  height: number;
  quality: number;
  scale: number;
  attempts: number;
}

function toBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Compress a capture to at most `maxBytes`, walking the shared ladder.
 *
 * Returns the last rung's output even if it is still over budget, rather than
 * throwing. Losing a child's work because it compressed badly would be a worse
 * outcome than a slightly oversized upload, and the caller records the real
 * byte size either way.
 */
export async function compressCapture(
  source: HTMLCanvasElement,
  maxBytes: number,
  longEdge: number,
): Promise<EncodedCapture> {
  const scratch = document.createElement("canvas");
  const ctx = scratch.getContext("2d");
  if (!ctx) throw new Error("2D canvas is unavailable");

  let last: EncodedCapture | null = null;

  for (let attempt = 0; attempt < ENCODE_LADDER.length; attempt += 1) {
    const step = ENCODE_LADDER[attempt]!;
    const { width, height } = captureDimensions(
      source.width,
      source.height,
      longEdge,
      step.scale,
    );

    let canvas = source;
    if (step.scale !== 1) {
      scratch.width = width;
      scratch.height = height;
      ctx.drawImage(source, 0, 0, width, height);
      canvas = scratch;
    }

    const blob = await toBlob(canvas, "image/webp", step.quality);
    if (!blob) continue;

    last = {
      blob,
      width: canvas.width,
      height: canvas.height,
      quality: step.quality,
      scale: step.scale,
      attempts: attempt + 1,
    };
    if (blob.size <= maxBytes) return last;
  }

  if (!last) throw new Error("This browser could not encode a WebP capture");
  return last;
}
