/** Pure multi-ticket analysis for Phase 5 batch capture. */

import type { TicketTemplate } from "@samajh/ticket-templates";

import { measureBlur } from "./blur";
import { measureBrightness } from "./brightness";
import { detectTickets, type DetectOptions, type DetectionResult } from "./detect";
import type { ScannerThresholds } from "./thresholds";
import type {
  BlurMetrics,
  BrightnessMetrics,
  Gray,
  Point,
  Quad,
  RejectionCode,
  TicketQuad,
} from "./types";

export const BATCH_MIN_TICKETS = 2;
export const BATCH_MAX_TICKETS = 5;
export const BATCH_MIN_FRAME_FRACTION = 0.035;

export interface BatchTicketAnalysis {
  index: number;
  ticket: TicketQuad;
  blur: BlurMetrics;
  brightness: BrightnessMetrics;
  rejections: RejectionCode[];
  acceptable: boolean;
}

export interface BatchAnalysis {
  tickets: TicketQuad[];
  perTicket: BatchTicketAnalysis[];
  markerCount: number;
  rejections: RejectionCode[];
  acceptable: boolean;
  elapsedMs: number;
  detection: DetectionResult;
}

function clock(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function projection(quad: Quad, axis: Point): [number, number] {
  const values = quad.map((p) => p.x * axis.x + p.y * axis.y);
  return [Math.min(...values), Math.max(...values)];
}

/** Convex-quad overlap via the separating-axis theorem. Touching is allowed. */
export function quadsOverlap(a: Quad, b: Quad): boolean {
  for (const quad of [a, b]) {
    for (let i = 0; i < 4; i += 1) {
      const p = quad[i]!;
      const q = quad[(i + 1) % 4]!;
      const axis = { x: -(q.y - p.y), y: q.x - p.x };
      const [a0, a1] = projection(a, axis);
      const [b0, b1] = projection(b, axis);
      if (a1 <= b0 || b1 <= a0) return false;
    }
  }
  return true;
}

function nearFrameEdge(quad: Quad, width: number, height: number): boolean {
  const margin = Math.max(2, Math.min(width, height) * 0.008);
  return quad.some(
    (p) => p.x <= margin || p.y <= margin || p.x >= width - margin || p.y >= height - margin,
  );
}

function pointInsideQuad(point: Point, quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    if (Math.abs(cross) < 1e-6) continue;
    const current = Math.sign(cross);
    if (sign !== 0 && current !== sign) return false;
    sign = current;
  }
  return true;
}

function spatialOrder(tickets: TicketQuad[]): TicketQuad[] {
  return [...tickets].sort((a, b) => {
    const ay = a.quad.reduce((sum, p) => sum + p.y, 0) / 4;
    const by = b.quad.reduce((sum, p) => sum + p.y, 0) / 4;
    if (Math.abs(ay - by) > 20) return ay - by;
    const ax = a.quad.reduce((sum, p) => sum + p.x, 0) / 4;
    const bx = b.quad.reduce((sum, p) => sum + p.x, 0) / 4;
    return ax - bx;
  });
}

/**
 * Remove cross-paper quads assembled from two real tickets' marker corners.
 * Such quads have no QR structure where the shared template says the QR must
 * be, while each real paper does. A genuinely obscured ticket is retained when
 * it is spatially separate from every high-confidence paper.
 */
export function deduplicateBatchTickets(
  candidates: TicketQuad[],
  minQrContrast: number,
): TicketQuad[] {
  const strong = candidates.filter((ticket) => ticket.qrContrast >= minQrContrast);
  if (strong.length > 0) return spatialOrder(strong);
  const selected = [...strong];
  const weak = candidates
    .filter((ticket) => ticket.qrContrast < minQrContrast)
    .sort((a, b) => b.qrContrast - a.qrContrast);
  for (const ticket of weak) {
    if (!selected.some((kept) => quadsOverlap(ticket.quad, kept.quad))) {
      selected.push(ticket);
    }
  }
  return spatialOrder(selected);
}

export function analyzeBatchFrame(
  gray: Gray,
  template: TicketTemplate,
  thresholds: ScannerThresholds,
  options: DetectOptions = {},
): BatchAnalysis {
  const startedAt = clock();
  // Five tickets need twenty genuine marker candidates. The detector still
  // bounds combinatorics, but the single-ticket cap of twelve cannot represent
  // a valid batch.
  const detection = detectTickets(
    gray,
    template,
    { ...thresholds, maxMarkerCandidates: Math.max(24, thresholds.maxMarkerCandidates) },
    options,
  );
  const tickets = deduplicateBatchTickets(detection.tickets, thresholds.minQrContrast);
  const global: RejectionCode[] = [];

  if (tickets.length === 0) {
    global.push(detection.markerCount > 0 ? "PARTIAL_TICKET" : "NO_TICKET");
  } else if (tickets.length < BATCH_MIN_TICKETS) {
    global.push("BATCH_REQUIRES_2");
  }
  if (tickets.length > BATCH_MAX_TICKETS) global.push("TOO_MANY_TICKETS");

  if (detection.candidates.some((candidate) => candidate.touchesBorder)) {
    global.push("PARTIAL_TICKET");
  }
  // Marker-like blobs inside an accepted ticket are expected printed clutter.
  // Marker-like blobs outside every accepted quad are evidence of another
  // paper whose remaining corners could not form a complete ticket.
  if (
    tickets.length > 0 &&
    detection.candidates.some(
      (candidate) => !tickets.some((ticket) => pointInsideQuad(candidate.centroid, ticket.quad)),
    )
  ) {
    if (!global.includes("PARTIAL_TICKET")) global.push("PARTIAL_TICKET");
  }

  for (let i = 0; i < tickets.length; i += 1) {
    for (let j = i + 1; j < tickets.length; j += 1) {
      if (quadsOverlap(tickets[i]!.quad, tickets[j]!.quad)) {
        global.push("OVERLAPPING_TICKETS");
      }
    }
  }

  const perTicket = tickets.map((ticket, index): BatchTicketAnalysis => {
    const rejections: RejectionCode[] = [];
    if (
      ticket.frameFraction < BATCH_MIN_FRAME_FRACTION ||
      nearFrameEdge(ticket.quad, gray.width, gray.height)
    ) {
      rejections.push(
        nearFrameEdge(ticket.quad, gray.width, gray.height)
          ? "PARTIAL_TICKET"
          : "TICKET_TOO_SMALL",
      );
    }
    if (
      ticket.perspective.maxCornerDeviationDeg > thresholds.maxCornerDeviationDeg ||
      ticket.perspective.horizontalSymmetry < thresholds.minSideSymmetry ||
      ticket.perspective.verticalSymmetry < thresholds.minSideSymmetry
    ) {
      rejections.push("TOO_SKEWED");
    }
    if (ticket.qrContrast < thresholds.minQrContrast) rejections.push("QR_OBSCURED");

    const brightness = measureBrightness(gray, ticket.quad, thresholds.clipLevel);
    if (brightness.meanLuma < thresholds.minMeanLuma) rejections.push("TOO_DARK");
    else if (
      brightness.clippedFraction > thresholds.overexposedFraction ||
      brightness.meanLuma > thresholds.maxMeanLuma
    ) rejections.push("TOO_BRIGHT");
    else if (brightness.clippedFraction > thresholds.maxClippedFraction) rejections.push("GLARE");

    const blur = measureBlur(gray, ticket.quad);
    if (blur.variance < thresholds.minLaplacianVariance) rejections.push("BLURRY");
    return { index, ticket, blur, brightness, rejections, acceptable: rejections.length === 0 };
  });

  for (const item of perTicket) {
    for (const code of item.rejections) if (!global.includes(code)) global.push(code);
  }

  return {
    tickets,
    perTicket,
    markerCount: detection.markerCount,
    rejections: global,
    acceptable:
      tickets.length >= BATCH_MIN_TICKETS &&
      tickets.length <= BATCH_MAX_TICKETS &&
      global.length === 0 &&
      perTicket.every((item) => item.acceptable),
    elapsedMs: clock() - startedAt,
    detection,
  };
}
