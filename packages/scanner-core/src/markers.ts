/**
 * Picking printed corner markers out of a frame's dark blobs.
 *
 * Detection is marker-based rather than a generic largest-quadrilateral search,
 * because the ticket template already prints four solid squares at known
 * normalized positions. Using them means the scanner is looking for something
 * whose exact geometry it knows, instead of guessing which bright rectangle in
 * a cluttered classroom is a piece of paper — and it makes the printed page and
 * the scanner share one source of truth, the same way the print renderer and
 * the crop pipeline already do.
 */

import type { Rect } from "@samajh/ticket-templates";

import type { Blob, MarkerCandidate, Point, Quad } from "./types";
import type { ScannerThresholds } from "./thresholds";
import { applyHomography, homographyFromPoints } from "./geometry";

/** Why a dark blob was not offered to the quad search. */
export type BlobRejectRule =
  | "touches-border"
  | "degenerate"
  | "too-small"
  | "too-large"
  | "aspect"
  | "fill";

export interface BlobReject {
  rule: BlobRejectRule;
  width: number;
  height: number;
  areaFraction: number;
  aspect: number;
  fill: number;
  centroid: Point;
  /** The value the failing rule measured, and the bound it is judged against. */
  measured: number;
  expected: string;
}

export interface CandidateSweep {
  /** Survivors, highest score first, truncated to the candidate cap. */
  candidates: MarkerCandidate[];
  /** How many blobs passed every filter *before* the cap truncated them. */
  preCapCount: number;
  /** Blobs the filters refused. Populated only when `trace` is set. */
  rejects: BlobReject[];
  /**
   * One verdict per input blob, in input order, so a component can be traced
   * from the labelled pixel map through to the reason it was refused.
   */
  verdicts: (BlobRejectRule | "accepted")[];
}

/**
 * Run the marker pre-filters over a frame's blobs, reporting what was refused.
 *
 * The rejection list matters as much as the survivors: a corner marker that
 * fuses with the printed page border becomes one perimeter-spanning blob and
 * disappears as `too-large`, which looks identical from the outside to "there
 * was no ticket". Only the reject list tells those two apart.
 */
export function sweepMarkerCandidates(
  blobs: readonly Blob[],
  frameWidth: number,
  frameHeight: number,
  thresholds: ScannerThresholds,
  trace = false,
): CandidateSweep {
  const frameArea = frameWidth * frameHeight;
  if (frameArea === 0) {
    return { candidates: [], preCapCount: 0, rejects: [], verdicts: [] };
  }

  const candidates: MarkerCandidate[] = [];
  const rejects: BlobReject[] = [];
  const verdicts: (BlobRejectRule | "accepted")[] = new Array(blobs.length).fill("accepted");

  for (let index = 0; index < blobs.length; index += 1) {
    const blob = blobs[index]!;
    const width = blob.maxX - blob.minX + 1;
    const height = blob.maxY - blob.minY + 1;
    const boxArea = Math.max(1, width * height);
    const areaFraction = boxArea / frameArea;
    const aspect = height === 0 ? 0 : width / height;
    const fill = blob.area / boxArea;

    const refuse = (rule: BlobRejectRule, measured: number, expected: string) => {
      verdicts[index] = rule;
      if (trace) {
        rejects.push({
          rule,
          width,
          height,
          areaFraction,
          aspect,
          fill,
          centroid: blob.centroid,
          measured,
          expected,
        });
      }
    };

    // A marker touching the frame edge is cut off, so its centroid no longer
    // sits where the template says it does. Better to see three markers and
    // ask the teacher to pull back than to solve a homography from a lie.
    if (blob.touchesBorder) {
      refuse("touches-border", 1, "0");
      continue;
    }
    if (width <= 1 || height <= 1) {
      refuse("degenerate", Math.min(width, height), "> 1 px");
      continue;
    }
    if (areaFraction < thresholds.markerAreaFractionMin) {
      refuse("too-small", areaFraction, `>= ${thresholds.markerAreaFractionMin}`);
      continue;
    }
    if (areaFraction > thresholds.markerAreaFractionMax) {
      refuse("too-large", areaFraction, `<= ${thresholds.markerAreaFractionMax}`);
      continue;
    }
    if (aspect < thresholds.markerAspectMin || aspect > thresholds.markerAspectMax) {
      refuse(
        "aspect",
        aspect,
        `${thresholds.markerAspectMin}-${thresholds.markerAspectMax}`,
      );
      continue;
    }
    if (fill < thresholds.markerFillMin) {
      refuse("fill", fill, `>= ${thresholds.markerFillMin}`);
      continue;
    }

    // Rank by size, because size is what tells a corner marker from the rest
    // of the printed page: the template's corners are 74 units square, larger
    // than every other box on it (QR finder rings ~43, question badges 40).
    // It is also the discriminator `verifyCornerMarkers` uses downstream, so
    // ranking this way makes the cap agree with the check instead of starving
    // it.
    //
    // Ranking by squareness instead — which this did — is inverted under
    // perspective, and the effect is not subtle. Squareness and fill have
    // already been applied above as *gates*, so everything here is square
    // enough; re-scoring by them only re-penalises the foreshortening that a
    // real corner marker necessarily has. A 74x74 corner seen at a normal
    // hand-held tilt lands as a 31x40 bbox (aspect 0.78, fill 0.83) and scores
    // 0.55, while an 11x11 interior box quantises to exactly 1.00 aspect and
    // scores 0.88. The four things being searched for sort to the bottom of
    // the list, and the cap then removes them first.
    candidates.push({ ...blob, aspect, fill, score: areaFraction });
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    candidates: candidates.slice(0, thresholds.maxMarkerCandidates),
    preCapCount: candidates.length,
    rejects,
    verdicts,
  };
}

export function markerCandidates(
  blobs: readonly Blob[],
  frameWidth: number,
  frameHeight: number,
  thresholds: ScannerThresholds,
): MarkerCandidate[] {
  return sweepMarkerCandidates(blobs, frameWidth, frameHeight, thresholds).candidates;
}

export interface CornerVerification {
  /** True when every corner's blob matches the template geometry it should. */
  passed: boolean;
  /**
   * Per-corner ratio of the blob's bbox area to the bbox area the template's
   * corner-marker rectangle should produce at that corner, in template order
   * (tl, tr, br, bl). 1 means a perfect match; ~0.34 is what a QR finder ring
   * substitutes for a corner shows.
   */
  areaMatches: number[];
  /** First corner (template order) whose blob failed the size check, else -1. */
  failedCorner: number;
}

/**
 * Check that the four blobs in a candidate quad really are the printed corner
 * markers, by solving the quad's own homography and confirming each corner's
 * blob is the size the template says that marker should be.
 *
 * The shape filters in `markerCandidates` admit the QR box's finder rings and
 * the question-number badges too — they are printed squares of roughly the
 * right size — and any four of those can pass the loose quad-geometry gates,
 * producing a ghost "ticket" made of interior boxes. This check kills those
 * quads: the homography is fitted to the four blobs' own centroids, so the
 * predicted marker size at each corner is exactly the size a real corner
 * marker must have *at that scale*, and an interior box — printed smaller than
 * the 74x74 corner squares — always falls short of it, regardless of how the
 * page is tilted.
 */
export function verifyCornerMarkers(
  quad: Quad,
  markers: readonly MarkerCandidate[],
  cornerRects: readonly Rect[],
  minAreaRatio: number,
): CornerVerification {
  const areaMatches = [0, 0, 0, 0];
  const noQuad: CornerVerification = { passed: false, areaMatches, failedCorner: 0 };
  if (markers.length !== 4 || cornerRects.length !== 4) return noQuad;

  const centres: Point[] = cornerRects.map((r) => ({
    x: r.x + r.width / 2,
    y: r.y + r.height / 2,
  }));
  const h = homographyFromPoints(centres, quad);
  if (!h) return noQuad;

  let failedCorner = -1;
  for (let i = 0; i < 4; i += 1) {
    const rect = cornerRects[i]!;
    const mapped = [
      applyHomography(h, { x: rect.x, y: rect.y }),
      applyHomography(h, { x: rect.x + rect.width, y: rect.y }),
      applyHomography(h, { x: rect.x + rect.width, y: rect.y + rect.height }),
      applyHomography(h, { x: rect.x, y: rect.y + rect.height }),
    ];

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of mapped) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const predicted = (maxX - minX) * (maxY - minY);

    const blob = markers[i]!;
    const actual = (blob.maxX - blob.minX + 1) * (blob.maxY - blob.minY + 1);
    const ratio =
      predicted === 0 || actual === 0
        ? 0
        : Math.min(predicted, actual) / Math.max(predicted, actual);
    areaMatches[i] = ratio;
    if (failedCorner === -1 && ratio < minAreaRatio) failedCorner = i;
  }

  return { passed: failedCorner === -1, areaMatches, failedCorner };
}
