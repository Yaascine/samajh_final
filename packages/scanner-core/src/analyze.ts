/**
 * One frame in, one decision out.
 *
 * This is the only place that turns measurements into rejections. Keeping the
 * gates together — rather than sprinkling them through detection — means the
 * complete list of reasons the scanner will refuse to capture can be read in
 * one screen, which matters when the answer to "why won't it take my ticket?"
 * has to be found in a classroom rather than a debugger.
 */

import type { TicketTemplate } from "@samajh/ticket-templates";

import { measureBlur } from "./blur";
import { measureBrightness } from "./brightness";
import { detectTickets, type DetectOptions, type DetectionResult } from "./detect";
import type { ScannerThresholds } from "./thresholds";
import type { FrameAnalysis, Gray, RejectionCode } from "./types";

export interface AnalyzeResult extends FrameAnalysis {
  /** Kept for the debug overlay; not part of the capture decision. */
  detection: DetectionResult;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function analyzeFrame(
  gray: Gray,
  template: TicketTemplate,
  thresholds: ScannerThresholds,
  options: DetectOptions = {},
): AnalyzeResult {
  const startedAt = now();
  const detection = detectTickets(gray, template, thresholds, options);
  const rejections: RejectionCode[] = [];

  if (detection.tickets.length === 0) {
    // Seeing some markers but not four is a different situation from seeing
    // none: the ticket is there and partly out of shot, so the advice is
    // "show all four corners", not "point at a ticket".
    rejections.push(detection.markerCount > 0 ? "PARTIAL_TICKET" : "NO_TICKET");
    return {
      tickets: [],
      ticket: null,
      markerCount: detection.markerCount,
      blur: null,
      brightness: null,
      rejections,
      acceptable: false,
      elapsedMs: now() - startedAt,
      detection,
    };
  }

  if (detection.tickets.length > 1) rejections.push("MULTIPLE_TICKETS");

  const ticket = detection.tickets[0]!;

  if (ticket.frameFraction < thresholds.minFrameFraction) rejections.push("TOO_FAR");

  if (
    ticket.perspective.maxCornerDeviationDeg > thresholds.maxCornerDeviationDeg ||
    ticket.perspective.horizontalSymmetry < thresholds.minSideSymmetry ||
    ticket.perspective.verticalSymmetry < thresholds.minSideSymmetry
  ) {
    rejections.push("TOO_SKEWED");
  }

  if (ticket.qrContrast < thresholds.minQrContrast) rejections.push("QR_OBSCURED");

  // Exactly one lighting instruction. The three cases are mutually exclusive
  // by construction: a frame cannot be simultaneously too dark to read, blown
  // out end to end, and merely carrying a reflection, and offering two of
  // those at once tells the teacher nothing about which to act on.
  const brightness = measureBrightness(gray, ticket.quad, thresholds.clipLevel);
  if (brightness.meanLuma < thresholds.minMeanLuma) {
    rejections.push("TOO_DARK");
  } else if (
    brightness.clippedFraction > thresholds.overexposedFraction ||
    brightness.meanLuma > thresholds.maxMeanLuma
  ) {
    rejections.push("TOO_BRIGHT");
  } else if (brightness.clippedFraction > thresholds.maxClippedFraction) {
    rejections.push("GLARE");
  }

  const blur = measureBlur(gray, ticket.quad);
  if (blur.variance < thresholds.minLaplacianVariance) rejections.push("BLURRY");

  return {
    tickets: detection.tickets,
    ticket,
    markerCount: detection.markerCount,
    blur,
    brightness,
    rejections,
    acceptable: rejections.length === 0,
    elapsedMs: now() - startedAt,
    detection,
  };
}
