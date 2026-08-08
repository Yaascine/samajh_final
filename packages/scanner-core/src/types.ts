/**
 * Core value types for the scanner.
 *
 * Everything here is plain data. No DOM types leak into the analysis path, so
 * the whole detection and capture pipeline can be exercised from Node with
 * synthetic frames — which is the only way to test a camera feature honestly.
 */

export interface Point {
  x: number;
  y: number;
}

/**
 * Four ticket corners, always in template order: top-left, top-right,
 * bottom-right, bottom-left, as the ticket is printed (not as it happens to
 * lie in front of the lens).
 */
export type Quad = readonly [Point, Point, Point, Point];

/** Single-channel 8-bit image. `data.length === width * height`. */
export interface Gray {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

/** A connected run of dark pixels found by the component labeller. */
export interface Blob {
  /** Pixel count, not bounding-box area. */
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centroid: Point;
  /** True when the blob reaches the frame edge, so it may be cut off. */
  touchesBorder: boolean;
}

/** A blob that survived the corner-marker filters. */
export interface MarkerCandidate extends Blob {
  /** bbox width / height, 1 for a perfect square. */
  aspect: number;
  /** pixel area / bbox area, near 1 for a solid printed square. */
  fill: number;
  /** 0..1, higher is more marker-like. Used to bound the search. */
  score: number;
}

/** One ticket found in a frame. */
export interface TicketQuad {
  /** Corners in template order, in analysis-frame pixel coordinates. */
  quad: Quad;
  /** Homography mapping normalized template space to the analysis frame. */
  homography: Homography;
  /** Quad area as a fraction of the whole frame. */
  frameFraction: number;
  /** Perspective health, see `geometry.perspectiveMetrics`. */
  perspective: PerspectiveMetrics;
  /**
   * Confidence that the ticket is the right way up, 0..1. The margin between
   * the two candidate rotations, scored on the printed QR box that the
   * template pins to one corner.
   */
  orientationConfidence: number;
  /**
   * Absolute structure visible in the QR box, 0..1. Low means the code is
   * covered, glared out or too small to resolve — the capture would reach the
   * backend with nothing to identify it by.
   */
  qrContrast: number;
}

/** Row-major 3x3 matrix. */
export type Homography = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export interface PerspectiveMetrics {
  /** Largest deviation of any interior angle from 90 degrees, in degrees. */
  maxCornerDeviationDeg: number;
  /** min(top,bottom)/max(top,bottom) — 1 when the ticket faces the lens. */
  horizontalSymmetry: number;
  /** min(left,right)/max(left,right). */
  verticalSymmetry: number;
  /** Observed width/height ratio of the marker quad. */
  aspect: number;
}

export interface BlurMetrics {
  /** Variance of the Laplacian inside the ticket. Higher is sharper. */
  variance: number;
  /** Pixels that contributed. A tiny sample makes `variance` meaningless. */
  samples: number;
}

export interface BrightnessMetrics {
  /** Mean luma inside the ticket, 0..255. */
  meanLuma: number;
  /** Fraction of pixels at or below the dark cutoff. */
  darkFraction: number;
  /** Fraction of pixels at or above the clipping cutoff — glare. */
  clippedFraction: number;
  samples: number;
}

/**
 * Why the scanner is not capturing right now. Ordered by how the UI should
 * prioritise them: framing problems first, then quality, then steadiness.
 */
export type RejectionCode =
  | "NO_TICKET"
  | "PARTIAL_TICKET"
  | "MULTIPLE_TICKETS"
  | "BATCH_REQUIRES_2"
  | "TOO_MANY_TICKETS"
  | "OVERLAPPING_TICKETS"
  | "TICKET_TOO_SMALL"
  | "TOO_FAR"
  | "TOO_SKEWED"
  | "QR_OBSCURED"
  | "BLURRY"
  | "TOO_DARK"
  | "TOO_BRIGHT"
  | "GLARE"
  | "NOT_STEADY"
  | "DUPLICATE";

/** Result of analysing one frame. Pure data, safe to log. */
export interface FrameAnalysis {
  /** Tickets found. Length drives NO_TICKET / MULTIPLE_TICKETS. */
  tickets: TicketQuad[];
  /** Marker blobs that passed the shape filters, before quad grouping. */
  markerCount: number;
  /** The single ticket under consideration, when exactly one was found. */
  ticket: TicketQuad | null;
  blur: BlurMetrics | null;
  brightness: BrightnessMetrics | null;
  /** Empty when the frame is capture-worthy. */
  rejections: RejectionCode[];
  /** True when `rejections` is empty. */
  acceptable: boolean;
  /** Wall-clock cost of the analysis, milliseconds. */
  elapsedMs: number;
}
