"use client";

import {
  applyHomography,
  captureDimensions,
  grayFromRGBA,
  type Homography,
  type Gray,
} from "@samajh/scanner-core";
import type { TicketTemplate } from "@samajh/ticket-templates";

/**
 * Pixel plumbing between the camera and the analysis code.
 *
 * The one interesting decision here: analysis frames are drawn straight to a
 * small canvas at the target width rather than grabbed full size and then
 * downscaled in JavaScript. `drawImage` does the resampling on the GPU, which
 * on a phone is the difference between an analysis budget of 6 ms and one of
 * 40 ms.
 */

export interface FrameGrabber {
  analysis: HTMLCanvasElement;
  capture: HTMLCanvasElement;
}

export function createGrabber(): FrameGrabber {
  return {
    analysis: document.createElement("canvas"),
    capture: document.createElement("canvas"),
  };
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext("2d", { willReadFrequently: true });
}

export function videoReady(video: HTMLVideoElement | null): video is HTMLVideoElement {
  return (
    !!video &&
    video.readyState >= 2 &&
    video.videoWidth > 0 &&
    video.videoHeight > 0
  );
}

/** Downscaled grayscale frame for detection. */
export function grabAnalysisFrame(
  video: HTMLVideoElement,
  grabber: FrameGrabber,
  analysisWidth: number,
): Gray | null {
  const scale = analysisWidth / video.videoWidth;
  const width = analysisWidth;
  const height = Math.max(1, Math.round(video.videoHeight * scale));

  const canvas = grabber.analysis;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = context2d(canvas);
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  return grayFromRGBA(image.data, width, height);
}

export interface CapturedFrame {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Grayscale of the capture, for the perceptual hash. */
  gray: Gray;
  /** Analysis-frame pixels per capture-frame pixel. */
  scaleX: number;
  scaleY: number;
}

/** Full-resolution frame, clamped to the configured long edge. */
export function grabCaptureFrame(
  video: HTMLVideoElement,
  grabber: FrameGrabber,
  longEdge: number,
  analysisWidth: number,
): CapturedFrame | null {
  const { width, height } = captureDimensions(
    video.videoWidth,
    video.videoHeight,
    longEdge,
  );
  if (width === 0 || height === 0) return null;

  const canvas = grabber.capture;
  canvas.width = width;
  canvas.height = height;

  const ctx = context2d(canvas);
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);

  const analysisHeight = Math.max(
    1,
    Math.round(video.videoHeight * (analysisWidth / video.videoWidth)),
  );

  return {
    canvas,
    width,
    height,
    gray: grayFromRGBA(image.data, width, height),
    scaleX: width / analysisWidth,
    scaleY: height / analysisHeight,
  };
}

/** Perspective-correct one ticket from a preserved full batch frame. */
export function rectifyTicketCanvas(
  source: HTMLCanvasElement,
  templateToSource: Homography,
  template: TicketTemplate,
  outputWidth = 720,
): HTMLCanvasElement {
  const output = document.createElement("canvas");
  output.width = outputWidth;
  output.height = Math.round(
    outputWidth * (template.normalized_height / template.normalized_width),
  );
  const sourceContext = source.getContext("2d", { willReadFrequently: true });
  const outputContext = output.getContext("2d");
  if (!sourceContext || !outputContext) throw new Error("2D canvas is unavailable");
  const input = sourceContext.getImageData(0, 0, source.width, source.height);
  const result = outputContext.createImageData(output.width, output.height);

  for (let y = 0; y < output.height; y += 1) {
    const v = ((y + 0.5) / output.height) * template.normalized_height;
    for (let x = 0; x < output.width; x += 1) {
      const u = ((x + 0.5) / output.width) * template.normalized_width;
      const point = applyHomography(templateToSource, { x: u, y: v });
      const sx = Math.max(0, Math.min(source.width - 1, Math.round(point.x)));
      const sy = Math.max(0, Math.min(source.height - 1, Math.round(point.y)));
      const from = (sy * source.width + sx) * 4;
      const to = (y * output.width + x) * 4;
      result.data[to] = input.data[from]!;
      result.data[to + 1] = input.data[from + 1]!;
      result.data[to + 2] = input.data[from + 2]!;
      result.data[to + 3] = 255;
    }
  }
  outputContext.putImageData(result, 0, 0);
  return output;
}
