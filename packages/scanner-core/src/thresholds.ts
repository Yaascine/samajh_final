/**
 * Every tunable number the scanner uses, in one file.
 *
 * Same reasoning as `apps/api/samajh_api/core/config.py`: calibrating against
 * real classroom lighting has to mean editing one table and re-running the
 * fixture suite, not grepping for magic constants across a detection pipeline.
 */

export interface ScannerThresholds {
  /** Width the camera frame is downscaled to before any analysis. */
  analysisWidth: number;
  /** Target gap between analyses, milliseconds. */
  analysisIntervalMs: number;

  // --- marker blob filters ---
  /** Accepted bbox width/height for a printed corner square. */
  markerAspectMin: number;
  markerAspectMax: number;
  /** Accepted pixels/bbox-area for a solid square. */
  markerFillMin: number;
  /** Marker bbox area as a fraction of the frame. */
  markerAreaFractionMin: number;
  markerAreaFractionMax: number;
  /** Cap on candidates fed to quad search, keeping the combinatorics bounded. */
  maxMarkerCandidates: number;
  /**
   * Minimum ratio of a corner blob's bbox area to the area the template's
   * corner-marker rectangle should occupy at that corner, once the quad's own
   * homography is solved.
   *
   * This is a *size* check, not a shape check: the four printed corner squares
   * are identical (74x74 in the template), while everything else printed on the
   * page — QR finder rings, question-number badges — is smaller. Because the
   * ratio compares the blob against the homography's prediction at the same
   * location, it reduces to the ratio of printed sizes and cannot be fooled by
   * perspective: a quad that substitutes an interior box for a corner marker
   * always fails it.
   */
  markerAreaMatchMin: number;

  // --- ticket quad validation ---
  /** Ticket quad area as a fraction of the frame, below which it is too far. */
  minFrameFraction: number;
  /** Above this the ticket is clipped by the viewport edges. */
  maxFrameFraction: number;
  /** Tolerated relative departure from the template's marker-quad aspect. */
  aspectTolerance: number;
  /**
   * Detection floor, distinct from `minFrameFraction`. A distant ticket must
   * still be *found* so the scanner can say "move closer" instead of "no
   * ticket here" — the two are different failures and need different advice.
   */
  detectMinFrameFraction: number;
  /** Loose geometric sanity bounds used while grouping markers into quads. */
  detectMinSideSymmetry: number;
  detectMaxCornerDeviationDeg: number;
  /** Largest tolerated interior-angle deviation from 90 degrees. */
  maxCornerDeviationDeg: number;
  /** Minimum min/max ratio for opposite sides. */
  minSideSymmetry: number;
  /** Below this margin the scanner cannot tell which way up the ticket is. */
  minOrientationConfidence: number;
  /** Below this the printed code is covered or washed out. */
  minQrContrast: number;

  // --- quality gates ---
  /** Variance of Laplacian below which the ticket is called blurred. */
  minLaplacianVariance: number;
  /** Mean luma bounds inside the ticket. */
  minMeanLuma: number;
  maxMeanLuma: number;
  /** Pixel value at or above which a pixel counts as blown out. */
  clipLevel: number;
  /** Fraction of blown-out pixels that counts as a reflection. */
  maxClippedFraction: number;
  /** Above this, the whole frame is overexposed rather than merely reflecting. */
  overexposedFraction: number;

  // --- stability and capture ---
  /** Corner motion, as a fraction of the quad diagonal, still counted still. */
  stabilityMotionFraction: number;
  /** Continuous still time required before an automatic capture. */
  holdSteadyMs: number;
  /** Frames without a ticket before the scanner accepts the next one. */
  removalFramesRequired: number;
  /** Quiet period after a capture, even once the ticket has gone. */
  cooldownMs: number;

  // --- duplicate suppression ---
  /** Hamming distance between 64-bit dHashes below which two scans match. */
  duplicateHammingMax: number;
  /** How long a hash keeps suppressing re-captures. */
  duplicateWindowMs: number;

  // --- upload ---
  /** PRD §2: captures are compressed to this ceiling before upload. */
  maxUploadBytes: number;
  /** Longest edge of the stored capture, pixels. */
  captureLongEdge: number;
}

export const DEFAULT_THRESHOLDS: ScannerThresholds = {
  analysisWidth: 480,
  analysisIntervalMs: 180,

  markerAspectMin: 0.55,
  markerAspectMax: 1.8,
  markerFillMin: 0.62,
  markerAreaFractionMin: 0.00018,
  markerAreaFractionMax: 0.05,
  maxMarkerCandidates: 12,
  markerAreaMatchMin: 0.45,

  minFrameFraction: 0.28,
  maxFrameFraction: 0.92,
  aspectTolerance: 0.42,
  detectMinFrameFraction: 0.03,
  detectMinSideSymmetry: 0.45,
  detectMaxCornerDeviationDeg: 48,
  maxCornerDeviationDeg: 32,
  minSideSymmetry: 0.62,
  minOrientationConfidence: 0.12,
  minQrContrast: 0.30,

  minLaplacianVariance: 300,
  minMeanLuma: 62,
  maxMeanLuma: 246,
  clipLevel: 248,
  maxClippedFraction: 0.055,
  overexposedFraction: 0.35,

  stabilityMotionFraction: 0.016,
  holdSteadyMs: 800,
  removalFramesRequired: 3,
  cooldownMs: 600,

  duplicateHammingMax: 8,
  duplicateWindowMs: 6 * 60 * 60 * 1000,

  maxUploadBytes: 150 * 1024,
  captureLongEdge: 1600,
};

export function withThresholds(
  overrides: Partial<ScannerThresholds> = {},
): ScannerThresholds {
  return { ...DEFAULT_THRESHOLDS, ...overrides };
}
