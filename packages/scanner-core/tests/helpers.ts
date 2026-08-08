/**
 * Synthetic frames and synthetic tickets.
 *
 * The scanner is judged on whether it takes the right photograph at the right
 * moment. These builders let that be asserted without a camera: a test can
 * hand the machine a perfectly framed, perfectly sharp ticket that jitters by
 * exactly 4% of its diagonal and check that no capture fires.
 */

import type {
  FrameAnalysis,
  Homography,
  Point,
  Quad,
  RejectionCode,
  TicketQuad,
} from "../src/types";

export const IDENTITY_H: Homography = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function rect(x: number, y: number, w: number, h: number): Quad {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

export function shift(quad: Quad, dx: number, dy: number): Quad {
  return quad.map((p) => ({ x: p.x + dx, y: p.y + dy })) as unknown as Quad;
}

export function ticketQuad(overrides: Partial<TicketQuad> = {}): TicketQuad {
  return {
    quad: rect(100, 60, 280, 396),
    homography: IDENTITY_H,
    frameFraction: 0.48,
    perspective: {
      maxCornerDeviationDeg: 2,
      horizontalSymmetry: 0.98,
      verticalSymmetry: 0.97,
      aspect: 0.707,
    },
    orientationConfidence: 0.6,
    qrContrast: 0.8,
    ...overrides,
  };
}

export interface FrameOptions {
  ticket?: TicketQuad | null;
  tickets?: TicketQuad[];
  rejections?: RejectionCode[];
  markerCount?: number;
}

export function frame(options: FrameOptions = {}): FrameAnalysis {
  const ticket = options.ticket === undefined ? ticketQuad() : options.ticket;
  const tickets = options.tickets ?? (ticket ? [ticket] : []);
  const rejections = options.rejections ?? [];
  return {
    tickets,
    ticket,
    markerCount: options.markerCount ?? (ticket ? 4 : 0),
    blur: { variance: 400, samples: 5000 },
    brightness: {
      meanLuma: 168,
      darkFraction: 0.02,
      clippedFraction: 0.005,
      samples: 5000,
    },
    rejections,
    acceptable: rejections.length === 0,
    elapsedMs: 6,
  };
}

/** A frame with nothing in it. */
export function emptyFrame(rejections: RejectionCode[] = ["NO_TICKET"]): FrameAnalysis {
  return frame({ ticket: null, tickets: [], rejections, markerCount: 0 });
}

export function points(...values: Array<[number, number]>): Point[] {
  return values.map(([x, y]) => ({ x, y }));
}
