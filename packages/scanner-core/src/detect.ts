/**
 * Finding tickets in a frame.
 *
 * The pipeline is: Otsu threshold, connected components, marker-shaped blobs,
 * then group four of them into a quadrilateral whose proportions match the
 * template's own marker rectangle. Because the grouping is validated against
 * `packages/ticket-templates`, moving a corner marker in the JSON changes what
 * the scanner looks for at the same time as it changes what gets printed.
 *
 * Deliberately *not* a generic document-edge detector: a white ticket on a
 * white desk has no edge to find, and the printed markers are always there.
 */

import type { Rect, TicketTemplate } from "@samajh/ticket-templates";

import { binarize, otsuThreshold } from "./binarize";
import { findBlobs } from "./blobs";
import { bilinear } from "./gray";
import {
  applyHomography,
  homographyFromPoints,
  isConvex,
  orderCorners,
  perspectiveMetrics,
  quadArea,
} from "./geometry";
import {
  sweepMarkerCandidates,
  verifyCornerMarkers,
  type BlobReject,
  type BlobRejectRule,
} from "./markers";
import type { ScannerThresholds } from "./thresholds";
import type {
  Blob,
  Gray,
  Homography,
  MarkerCandidate,
  PerspectiveMetrics,
  Point,
  Quad,
  TicketQuad,
} from "./types";

const MARKER_ORDER = ["tl", "tr", "br", "bl"] as const;

/** Centres of the four printed corner markers, in normalized template space. */
export function templateMarkerCentres(template: TicketTemplate): Point[] {
  return MARKER_ORDER.map((id) => {
    const marker = template.corner_markers.find((m) => m.id === id);
    if (!marker) throw new Error(`Template ${template.template_id} is missing marker ${id}`);
    return { x: marker.x + marker.width / 2, y: marker.y + marker.height / 2 };
  });
}

/** Width/height of the marker-centre rectangle — what a flat scan should show. */
export function templateMarkerAspect(template: TicketTemplate): number {
  const [tl, tr, , bl] = templateMarkerCentres(template);
  return (tr!.x - tl!.x) / (bl!.y - tl!.y);
}

export interface DetectionResult {
  tickets: TicketQuad[];
  candidates: MarkerCandidate[];
  /** Marker-shaped blobs found, whether or not they grouped into a ticket. */
  markerCount: number;
  /**
   * Distinct candidate blobs confirmed as printed corner markers of a
   * verified quad. This is "the ticket has all four corners", separate from
   * `markerCount`, which counts every square blob the loose pre-filter admits
   * — including the QR box's finder rings.
   */
  cornerCount: number;
  /**
   * Quads that passed the shape gates but were refused because one of their
   * "corners" was not the size the template says a corner marker is. Exposed
   * for the debug overlay; the number is a fingerprint of how much interior
   * clutter the page carries.
   */
  rejectedQuads: RejectedQuad[];
  /** The Otsu threshold used, exposed for the debug overlay. */
  inkThreshold: number;
  /** Blobs that passed the marker filters before the candidate cap truncated. */
  preCapCandidateCount: number;
  /** Full per-blob and per-quad rejection record; only when tracing is on. */
  trace: DetectionTrace | null;
}

export interface RejectedQuad {
  quad: Quad;
  reason: "marker-size";
  /** Per-corner blob/predicted area ratios, template order. */
  areaMatches: number[];
}

/** Every gate a group of four blobs has to clear to become a ticket. */
export type QuadRule =
  | "not-convex"
  | "frame-fraction"
  | "corner-deviation"
  | "side-symmetry"
  | "aspect"
  | "marker-size"
  | "orientation"
  | "overlap"
  | "accepted";

/**
 * One group of four candidate blobs, and what became of it.
 *
 * Recorded for every combination that got as far as having a shape, so the
 * debug overlay can answer "which rule refused my ticket, and by how much"
 * rather than only "no ticket". `measured` and `expected` describe the rule in
 * `rule`; the other fields are the full measurement set for that quad.
 */
export interface QuadTrace {
  id: number;
  /** Indices into `DetectionResult.candidates`, in quad order. */
  markerIds: number[];
  corners: Quad;
  area: number;
  frameFraction: number;
  aspect: number;
  maxCornerDeviationDeg: number;
  horizontalSymmetry: number;
  verticalSymmetry: number;
  /** Per-corner blob/predicted size ratios; empty if verification never ran. */
  areaMatches: number[];
  /** Corner index that failed `marker-size`, else -1. */
  failedCorner: number;
  rule: QuadRule;
  measured: number;
  expected: string;
}

/**
 * One connected component, with everything needed to decide whether it is a
 * printed corner marker, a piece of interior clutter, or a corner marker that
 * has merged into the printed page border.
 */
export interface ComponentTrace {
  id: number;
  /** Pixel count, not bbox area. */
  area: number;
  minX: number;
  minY: number;
  width: number;
  height: number;
  centroid: Point;
  aspect: number;
  fill: number;
  areaFraction: number;
  /** Reaches the edge of the *video frame*, so it may be cut off. */
  touchesFrameBorder: boolean;
  /**
   * For each of this component's four bbox corners, the fraction of a
   * marker-sized window — placed where the template says a corner marker sits
   * inside the page — whose pixels belong to *this* component.
   *
   * This is the fusion test. A component that is only the printed page border
   * reads near 0: the border line runs at 1.8-2.4% of the page width, while
   * the window spans 4.0-11.4%, so they do not overlap. A component that has
   * swallowed the corner markers reads near 1. Nothing else produces four high
   * readings on one page-sized component.
   */
  cornerSolidity: number[];
  /** How many of `cornerSolidity` are at least 0.5. */
  cornersOwned: number;
  /**
   * This component looks like the printed page border with the corner markers
   * merged into it.
   *
   * All three conditions are needed. `cornersOwned` alone is not enough: the
   * desk behind the page is one frame-spanning dark component whose bbox
   * corners are trivially its own, and it scores 4. What separates them is
   * `fill` — a border is a thin outline enclosing mostly paper (0.02 apart,
   * 0.10 fused), while a solid background is around 0.5 — and being far larger
   * than any marker may legitimately be.
   */
  looksFused: boolean;
  verdict: "accepted" | BlobRejectRule;
}

export interface DetectionTrace {
  /** Every connected component, in label order. */
  components: ComponentTrace[];
  /** Connected components found, before any marker filtering. */
  blobCount: number;
  /** Blobs that passed every marker filter, before the candidate cap. */
  preCapCount: number;
  /** The cap that was applied. Equal to `preCapCount` means over-subscribed. */
  cap: number;
  blobRejects: BlobReject[];
  /**
   * Quads that reached the shape gates, accepted and rejected alike. Quads
   * that were not even convex are counted in `notConvex` rather than stored,
   * because they are most of the combinations and none of the information.
   */
  quads: QuadTrace[];
  notConvex: number;
  combinations: number;
}

/**
 * Measure, for one component, how much of it sits where the page's corner
 * markers would be if that component's bounding box were the page.
 *
 * The window is derived from the template rather than chosen: marker centres
 * are at 77/1000 and 77/1414 of the page, and the markers are 74 units square.
 */
function cornerSolidity(
  labels: Int32Array,
  frameWidth: number,
  frameHeight: number,
  blob: Blob,
  label: number,
  template: TicketTemplate,
): number[] {
  const boxWidth = blob.maxX - blob.minX + 1;
  const boxHeight = blob.maxY - blob.minY + 1;
  const marker = template.corner_markers[0]!;
  const insetX = ((marker.x + marker.width / 2) / template.normalized_width) * boxWidth;
  const insetY = ((marker.y + marker.height / 2) / template.normalized_height) * boxHeight;
  const halfW = Math.max(1, ((marker.width / template.normalized_width) * boxWidth) / 2);
  const halfH = Math.max(1, ((marker.height / template.normalized_height) * boxHeight) / 2);

  const centres: Point[] = [
    { x: blob.minX + insetX, y: blob.minY + insetY },
    { x: blob.maxX - insetX, y: blob.minY + insetY },
    { x: blob.maxX - insetX, y: blob.maxY - insetY },
    { x: blob.minX + insetX, y: blob.maxY - insetY },
  ];

  return centres.map((centre) => {
    let owned = 0;
    let total = 0;
    const x0 = Math.max(0, Math.round(centre.x - halfW));
    const x1 = Math.min(frameWidth - 1, Math.round(centre.x + halfW));
    const y0 = Math.max(0, Math.round(centre.y - halfH));
    const y1 = Math.min(frameHeight - 1, Math.round(centre.y + halfH));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        total += 1;
        if (labels[y * frameWidth + x] === label) owned += 1;
      }
    }
    return total === 0 ? 0 : owned / total;
  });
}

function rotateQuad(quad: Quad, by: number): Quad {
  return [
    quad[by % 4]!,
    quad[(by + 1) % 4]!,
    quad[(by + 2) % 4]!,
    quad[(by + 3) % 4]!,
  ];
}

function withinTolerance(value: number, expected: number, tolerance: number): boolean {
  return Math.abs(value - expected) / expected <= tolerance;
}

/**
 * How much light-dark structure a normalized template rectangle contains once
 * mapped into the frame, as a 0..1 score.
 *
 * Contrast rather than ink coverage, and the distinction is load-bearing. A QR
 * code is roughly half black *alternating at high frequency*; a thumb over the
 * QR box is just as dark but flat. Scoring darkness alone makes an obscured
 * code look like the most confident reading on the page, which is exactly
 * backwards — it is the one case the teacher must be told about, because the
 * backend cannot attribute a capture whose code it cannot read.
 */
export function rectContrast(
  gray: Gray,
  homography: Homography,
  rect: Rect,
  grid = 16,
): number {
  const samples: number[] = new Array(grid * grid).fill(-1);

  for (let j = 0; j < grid; j += 1) {
    const v = rect.y + ((j + 0.5) / grid) * rect.height;
    for (let i = 0; i < grid; i += 1) {
      const u = rect.x + ((i + 0.5) / grid) * rect.width;
      const p = applyHomography(homography, { x: u, y: v });
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x < 0 || p.y < 0 || p.x >= gray.width || p.y >= gray.height) continue;
      samples[j * grid + i] = bilinear(gray, p.x, p.y);
    }
  }

  // Mean difference between *neighbouring* samples, not overall spread.
  // Spread cannot tell a QR code from a box with two ruled borders drawn
  // across it — both hold dark and light pixels. Only the code alternates at
  // every step, so neighbour difference is what separates them, and it was
  // measured at roughly 0.84 for a printed code against 0.08 for the blank
  // half of the page.
  let total = 0;
  let pairs = 0;
  const add = (a: number, b: number) => {
    if (a < 0 || b < 0) return;
    total += Math.abs(a - b);
    pairs += 1;
  };

  for (let j = 0; j < grid; j += 1) {
    for (let i = 0; i + 1 < grid; i += 1) add(samples[j * grid + i]!, samples[j * grid + i + 1]!);
  }
  for (let i = 0; i < grid; i += 1) {
    for (let j = 0; j + 1 < grid; j += 1) add(samples[j * grid + i]!, samples[(j + 1) * grid + i]!);
  }

  if (pairs < grid) return 0;
  return Math.min(1, total / pairs / 128);
}

interface GeometryCandidate {
  quad: Quad;
  area: number;
  /** The four candidates used, in `quad` order. */
  markers: MarkerCandidate[];
  metrics: PerspectiveMetrics;
  areaMatches: number[];
}

/** The outcome of the shape gates, carrying enough detail to explain itself. */
type GeometryVerdict =
  | { ok: true; quad: Quad; area: number; metrics: PerspectiveMetrics }
  | { ok: false; rule: "not-convex" }
  | {
      ok: false;
      rule: Exclude<QuadRule, "not-convex">;
      quad: Quad;
      area: number;
      metrics: PerspectiveMetrics;
      measured: number;
      expected: string;
    };

function evaluateGeometry(
  corners: Point[],
  frameArea: number,
  expectedAspect: number,
  thresholds: ScannerThresholds,
): GeometryVerdict {
  const quad = orderCorners(corners);
  if (!quad || !isConvex(quad)) return { ok: false, rule: "not-convex" };

  const area = quadArea(quad);
  const frameFraction = area / frameArea;
  const metrics = perspectiveMetrics(quad);
  const fail = (
    rule: Exclude<QuadRule, "not-convex">,
    measured: number,
    expected: string,
  ): GeometryVerdict => ({ ok: false, rule, quad, area, metrics, measured, expected });

  if (
    frameFraction < thresholds.detectMinFrameFraction ||
    frameFraction > thresholds.maxFrameFraction
  ) {
    return fail(
      "frame-fraction",
      frameFraction,
      `${thresholds.detectMinFrameFraction}-${thresholds.maxFrameFraction}`,
    );
  }

  if (metrics.maxCornerDeviationDeg > thresholds.detectMaxCornerDeviationDeg) {
    return fail(
      "corner-deviation",
      metrics.maxCornerDeviationDeg,
      `<= ${thresholds.detectMaxCornerDeviationDeg}`,
    );
  }

  const symmetry = Math.min(metrics.horizontalSymmetry, metrics.verticalSymmetry);
  if (symmetry < thresholds.detectMinSideSymmetry) {
    return fail("side-symmetry", symmetry, `>= ${thresholds.detectMinSideSymmetry}`);
  }

  // Upright only. Accepting the reciprocal aspect as well — a ticket lying on
  // its side — sounds generous, but two tickets side by side on a desk form a
  // marker set with exactly that shape, and it outranks both real tickets on
  // area. The batch scanner in Phase 5 depends on that case being read as two
  // tickets, so the sideways reading is refused here rather than papered over.
  if (!withinTolerance(metrics.aspect, expectedAspect, thresholds.aspectTolerance)) {
    const lo = expectedAspect * (1 - thresholds.aspectTolerance);
    const hi = expectedAspect * (1 + thresholds.aspectTolerance);
    return fail("aspect", metrics.aspect, `${lo.toFixed(3)}-${hi.toFixed(3)}`);
  }

  return { ok: true, quad, area, metrics };
}

/** Drop quads that describe the same piece of paper, keeping the largest. */
function suppressOverlaps(candidates: GeometryCandidate[]): GeometryCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.area - a.area);
  const kept: GeometryCandidate[] = [];

  for (const candidate of sorted) {
    const centre = centreOf(candidate.quad);
    const radius = Math.sqrt(candidate.area) * 0.5;
    const clashes = kept.some((other) => {
      const otherCentre = centreOf(other.quad);
      return Math.hypot(centre.x - otherCentre.x, centre.y - otherCentre.y) < radius;
    });
    if (!clashes) kept.push(candidate);
  }

  return kept;
}

function centreOf(quad: Quad): Point {
  return {
    x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4,
    y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4,
  };
}

/**
 * Decide which way up the ticket is by finding the rotation that puts the
 * printed QR box over the frame's densest structure.
 *
 * Only 0 and 180 degrees are candidates: `evaluateGeometry` has already
 * established the quad is upright, and a 90-degree relabelling would not match
 * the template aspect.
 */
function resolveOrientation(
  gray: Gray,
  candidate: GeometryCandidate,
  template: TicketTemplate,
  markerCentres: Point[],
): { quad: Quad; homography: Homography; confidence: number; contrast: number } | null {
  let best: { quad: Quad; homography: Homography; contrast: number } | null = null;
  let runnerUp = 0;

  for (const rotation of [0, 2]) {
    const quad = rotateQuad(candidate.quad, rotation);
    const homography = homographyFromPoints(markerCentres, quad);
    if (!homography) continue;

    const contrast = rectContrast(gray, homography, template.qr);
    if (!best || contrast > best.contrast) {
      if (best) runnerUp = best.contrast;
      best = { quad, homography, contrast };
    } else if (contrast > runnerUp) {
      runnerUp = contrast;
    }
  }

  if (!best) return null;

  // 0.35 is the gap a legible QR box shows over the blank half of the page.
  const confidence = Math.max(0, Math.min(1, (best.contrast - runnerUp) / 0.35));
  return {
    quad: best.quad,
    homography: best.homography,
    confidence,
    contrast: best.contrast,
  };
}

export interface DetectOptions {
  /**
   * Record why every blob and every group of four was refused. Off in normal
   * use — the trace allocates per frame — and on behind `?debug=1`.
   */
  trace?: boolean;
}

export function detectTickets(
  gray: Gray,
  template: TicketTemplate,
  thresholds: ScannerThresholds,
  options: DetectOptions = {},
): DetectionResult {
  const trace = options.trace ?? false;
  const frameArea = gray.width * gray.height;
  const inkThreshold = otsuThreshold(gray);
  const mask = binarize(gray, inkThreshold);

  const minBlobArea = Math.max(
    4,
    Math.floor(frameArea * thresholds.markerAreaFractionMin * thresholds.markerFillMin),
  );
  const labels = trace ? new Int32Array(gray.width * gray.height) : undefined;
  const blobs = findBlobs(mask, gray.width, gray.height, { minArea: minBlobArea, labels });
  const sweep = sweepMarkerCandidates(blobs, gray.width, gray.height, thresholds, trace);
  const candidates = sweep.candidates;

  const components: ComponentTrace[] = [];
  if (trace && labels) {
    blobs.forEach((blob, index) => {
      const width = blob.maxX - blob.minX + 1;
      const height = blob.maxY - blob.minY + 1;
      const boxArea = Math.max(1, width * height);
      const solidity = cornerSolidity(
        labels,
        gray.width,
        gray.height,
        blob,
        index + 1,
        template,
      );
      const owned = solidity.filter((s) => s >= 0.5).length;
      components.push({
        id: index,
        area: blob.area,
        minX: blob.minX,
        minY: blob.minY,
        width,
        height,
        centroid: blob.centroid,
        aspect: height === 0 ? 0 : width / height,
        fill: blob.area / boxArea,
        areaFraction: boxArea / frameArea,
        touchesFrameBorder: blob.touchesBorder,
        cornerSolidity: solidity,
        cornersOwned: owned,
        looksFused:
          owned >= 3 &&
          blob.area / boxArea < 0.35 &&
          boxArea / frameArea > thresholds.markerAreaFractionMax * 4,
        verdict: sweep.verdicts[index] ?? "accepted",
      });
    });
  }

  const cornerRects = MARKER_ORDER.map((id) => {
    const marker = template.corner_markers.find((m) => m.id === id);
    if (!marker) throw new Error(`Template ${template.template_id} is missing marker ${id}`);
    return marker;
  });

  const quadTraces: QuadTrace[] = [];
  let notConvex = 0;
  let combinations = 0;
  const makeTrace = (): DetectionTrace => ({
    components,
    blobCount: blobs.length,
    preCapCount: sweep.preCapCount,
    cap: thresholds.maxMarkerCandidates,
    blobRejects: sweep.rejects,
    quads: quadTraces,
    notConvex,
    combinations,
  });

  if (candidates.length < 4) {
    return {
      tickets: [],
      candidates,
      markerCount: candidates.length,
      cornerCount: 0,
      rejectedQuads: [],
      inkThreshold,
      preCapCandidateCount: sweep.preCapCount,
      trace: trace ? makeTrace() : null,
    };
  }

  const expectedAspect = templateMarkerAspect(template);
  const geometry: GeometryCandidate[] = [];
  const rejectedQuads: RejectedQuad[] = [];
  const indexOf = new Map<Point, number>();
  candidates.forEach((c, i) => indexOf.set(c.centroid, i));

  const record = (
    quad: Quad,
    area: number,
    metrics: PerspectiveMetrics,
    rule: QuadRule,
    measured: number,
    expected: string,
    areaMatches: number[] = [],
    failedCorner = -1,
  ) => {
    if (!trace) return;
    quadTraces.push({
      id: quadTraces.length,
      markerIds: quad.map((p) => indexOf.get(p) ?? -1),
      corners: quad,
      area,
      frameFraction: area / frameArea,
      aspect: metrics.aspect,
      maxCornerDeviationDeg: metrics.maxCornerDeviationDeg,
      horizontalSymmetry: metrics.horizontalSymmetry,
      verticalSymmetry: metrics.verticalSymmetry,
      areaMatches,
      failedCorner,
      rule,
      measured,
      expected,
    });
  };

  // The candidate list is capped in `sweepMarkerCandidates`, which bounds this
  // at C(12,4) = 495 — cheap, and cheap regardless of how cluttered the desk is.
  const n = candidates.length;
  for (let a = 0; a < n - 3; a += 1) {
    for (let b = a + 1; b < n - 2; b += 1) {
      for (let c = b + 1; c < n - 1; c += 1) {
        for (let d = c + 1; d < n; d += 1) {
          combinations += 1;
          const corners = [
            candidates[a]!.centroid,
            candidates[b]!.centroid,
            candidates[c]!.centroid,
            candidates[d]!.centroid,
          ];
          const evaluated = evaluateGeometry(corners, frameArea, expectedAspect, thresholds);
          if (!evaluated.ok) {
            if (evaluated.rule === "not-convex") notConvex += 1;
            else {
              record(
                evaluated.quad,
                evaluated.area,
                evaluated.metrics,
                evaluated.rule,
                evaluated.measured,
                evaluated.expected,
              );
            }
            continue;
          }

          // `orderCorners` reordered the *same point objects* it was given, so
          // each quad vertex is the centroid of exactly one candidate — and the
          // four candidates that built this quad.
          const markers = evaluated.quad.map(
            (p) => candidates.find((m) => m.centroid === p)!,
          );

          // The shape gates above only check that four squares make a
          // ticket-shaped rectangle. Interior boxes — the QR box's finder
          // rings, the question-number badges — also do that. Refuse any quad
          // whose corner blobs are not the size the template's corner markers
          // would be at those positions: those are the ghost "tickets" that
          // read as MULTIPLE_TICKETS / QR_OBSCURED on a single piece of paper.
          const verification = verifyCornerMarkers(
            evaluated.quad,
            markers,
            cornerRects,
            thresholds.markerAreaMatchMin,
          );
          if (!verification.passed) {
            rejectedQuads.push({
              quad: evaluated.quad,
              reason: "marker-size",
              areaMatches: verification.areaMatches,
            });
            record(
              evaluated.quad,
              evaluated.area,
              evaluated.metrics,
              "marker-size",
              verification.areaMatches[verification.failedCorner] ?? 0,
              `>= ${thresholds.markerAreaMatchMin}`,
              verification.areaMatches,
              verification.failedCorner,
            );
            continue;
          }

          geometry.push({
            quad: evaluated.quad,
            area: evaluated.area,
            markers,
            metrics: evaluated.metrics,
            areaMatches: verification.areaMatches,
          });
        }
      }
    }
  }

  const tickets: TicketQuad[] = [];
  const markerCentres = templateMarkerCentres(template);
  const cornerBlobs = new Set<MarkerCandidate>();
  const kept = suppressOverlaps(geometry);

  for (const candidate of trace ? geometry : []) {
    if (kept.includes(candidate)) continue;
    record(
      candidate.quad,
      candidate.area,
      candidate.metrics,
      "overlap",
      candidate.area,
      "largest quad on this paper wins",
      candidate.areaMatches,
    );
  }

  for (const candidate of kept) {
    const oriented = resolveOrientation(gray, candidate, template, markerCentres);
    if (!oriented) {
      record(
        candidate.quad,
        candidate.area,
        candidate.metrics,
        "orientation",
        0,
        "a solvable homography either way up",
        candidate.areaMatches,
      );
      continue;
    }
    for (const marker of candidate.markers) cornerBlobs.add(marker);
    record(
      oriented.quad,
      candidate.area,
      candidate.metrics,
      "accepted",
      Math.min(...candidate.areaMatches),
      `>= ${thresholds.markerAreaMatchMin}`,
      candidate.areaMatches,
    );
    tickets.push({
      quad: oriented.quad,
      homography: oriented.homography,
      frameFraction: candidate.area / frameArea,
      perspective: perspectiveMetrics(oriented.quad),
      orientationConfidence: oriented.confidence,
      qrContrast: oriented.contrast,
    });
  }

  tickets.sort((a, b) => b.frameFraction - a.frameFraction);
  return {
    tickets,
    candidates,
    markerCount: candidates.length,
    cornerCount: cornerBlobs.size,
    rejectedQuads,
    inkThreshold,
    preCapCandidateCount: sweep.preCapCount,
    trace: trace ? makeTrace() : null,
  };
}
