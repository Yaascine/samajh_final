/**
 * Calibration recording.
 *
 * The scanner's thresholds are tuned against real classroom lighting and
 * real hands, not against the synthetic frames in the test suite — a phone
 * held over a printed ticket produces metrics no renderer can be trusted to
 * predict. This module is the other half of that loop: it records the raw
 * values behind every gate for a few seconds of live camera time, then
 * summarises them into recommended threshold ranges.
 *
 * Nothing here applies a threshold. The recorder is display-only: it shows a
 * teacher's phone what the scanner is actually measuring, so a human (or the
 * next tuning pass) can decide where the limits belong.
 */

import type { AnalyzeResult } from "./analyze";
import type { RejectionCode } from "./types";

/** Default recording window: 4 s ≈ 22 frames at the 180 ms analysis interval. */
export const DEFAULT_CALIBRATION_MS = 4000;

/** One frame's worth of raw gate values, all present, none interpreted. */
export interface CalibrationSample {
  /** Analysis-frame timestamp, milliseconds. */
  at: number;
  /** Marker-shaped blobs that survived the blob filters. */
  markerCount: number;
  /** Blobs fed to the quad search (after the candidate cap). */
  candidateCount: number;
  /** Complete ticket quads found. Drives NO_TICKET / MULTIPLE_TICKETS. */
  ticketCount: number;
  /** The quad under consideration, when exactly one ticket was found. */
  frameFraction: number | null;
  aspect: number | null;
  maxCornerDeviationDeg: number | null;
  horizontalSymmetry: number | null;
  verticalSymmetry: number | null;
  qrContrast: number | null;
  orientationConfidence: number | null;
  blurVariance: number | null;
  meanLuma: number | null;
  clippedFraction: number | null;
  /** Corner motion as a fraction of the diagonal; null on the first frame. */
  motion: number | null;
  rejections: RejectionCode[];
}

/** Per-metric statistics over the frames where the metric was measured. */
export interface MetricStats {
  n: number;
  min: number;
  mean: number;
  max: number;
}

/** A suggested threshold range for one scanner gate, from observed frames. */
export interface ThresholdRecommendation {
  /** Threshold name as in thresholds.ts, for grepping back. */
  threshold: string;
  /** Observed min and max of the metric the gate judges. */
  observedMin: number;
  observedMax: number;
  /**
   * Value that would have accepted every observed frame, moved slightly off
   * the borderline so a real capture does not sit exactly on the limit.
   */
  suggested: number | null;
  /** Human-readable direction: which side of the limit is "good". */
  note: string;
}

export interface CalibrationSummary {
  /** Duration of the recording window, milliseconds. */
  seconds: number;
  /** Frames analysed during the window. */
  samples: number;
  /** Frames in which exactly one ticket was found and measured. */
  framed: number;
  /** Per-metric stats; null when the metric was never measured. */
  stats: Record<string, MetricStats | null>;
  recommendations: ThresholdRecommendation[];
}

export function collectCalibrationSample(
  analysis: AnalyzeResult,
  motion: number | null,
  at: number,
): CalibrationSample {
  const ticket = analysis.ticket;
  return {
    at,
    markerCount: analysis.markerCount,
    candidateCount: analysis.detection.candidates.length,
    ticketCount: analysis.tickets.length,
    frameFraction: ticket?.frameFraction ?? null,
    aspect: ticket?.perspective.aspect ?? null,
    maxCornerDeviationDeg: ticket?.perspective.maxCornerDeviationDeg ?? null,
    horizontalSymmetry: ticket?.perspective.horizontalSymmetry ?? null,
    verticalSymmetry: ticket?.perspective.verticalSymmetry ?? null,
    qrContrast: ticket?.qrContrast ?? null,
    orientationConfidence: ticket?.orientationConfidence ?? null,
    blurVariance: analysis.blur?.variance ?? null,
    meanLuma: analysis.brightness?.meanLuma ?? null,
    clippedFraction: analysis.brightness?.clippedFraction ?? null,
    motion,
    rejections: analysis.rejections,
  };
}

function stats(values: readonly (number | null)[]): MetricStats | null {
  const present = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (present.length === 0) return null;
  let min = present[0]!;
  let max = present[0]!;
  let sum = 0;
  for (const v of present) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { n: present.length, min, mean: sum / present.length, max };
}

function round(value: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

interface RecommendationSpec {
  threshold: string;
  metric: keyof CalibrationSample;
  /** "at-least": the metric must clear the threshold (below = rejected). */
  direction: "at-least" | "at-most";
  /** Margin away from the borderline: <1 relaxes a floor, >1 a ceiling. */
  margin: number;
}

/**
 * Maps the observed bounds of each metric onto the corresponding threshold.
 *
 * A "floor" threshold (minFrameFraction, minQrContrast, ...) rejects values
 * *below* it, so to accept every observed frame it must sit at or under the
 * observed minimum — pushed a little lower by the margin so a real capture
 * isn't resting on the limit. A "ceiling" threshold works the same way from
 * the observed maximum.
 */
const RECOMMENDATIONS: readonly RecommendationSpec[] = [
  { threshold: "minFrameFraction", metric: "frameFraction", direction: "at-least", margin: 0.9 },
  { threshold: "maxFrameFraction", metric: "frameFraction", direction: "at-most", margin: 1.05 },
  {
    threshold: "maxCornerDeviationDeg",
    metric: "maxCornerDeviationDeg",
    direction: "at-most",
    margin: 1.2,
  },
  { threshold: "minQrContrast", metric: "qrContrast", direction: "at-least", margin: 0.85 },
  {
    threshold: "minOrientationConfidence",
    metric: "orientationConfidence",
    direction: "at-least",
    margin: 0.85,
  },
  {
    threshold: "minLaplacianVariance",
    metric: "blurVariance",
    direction: "at-least",
    margin: 0.8,
  },
  { threshold: "minMeanLuma", metric: "meanLuma", direction: "at-least", margin: 0.9 },
  { threshold: "maxMeanLuma", metric: "meanLuma", direction: "at-most", margin: 1.05 },
  { threshold: "maxClippedFraction", metric: "clippedFraction", direction: "at-most", margin: 1.2 },
  { threshold: "stabilityMotionFraction", metric: "motion", direction: "at-most", margin: 1.5 },
];

/** The worst symmetry of each frame — what minSideSymmetry actually judges. */
function sideSymmetry(sample: CalibrationSample): number | null {
  if (sample.horizontalSymmetry === null || sample.verticalSymmetry === null) return null;
  return Math.min(sample.horizontalSymmetry, sample.verticalSymmetry);
}

export function summarizeCalibration(samples: readonly CalibrationSample[]): CalibrationSummary {
  if (samples.length === 0) {
    return { seconds: 0, samples: 0, framed: 0, stats: {}, recommendations: [] };
  }

  const metricStats: Record<string, MetricStats | null> = {
    markerCount: stats(samples.map((s) => s.markerCount)),
    candidateCount: stats(samples.map((s) => s.candidateCount)),
    ticketCount: stats(samples.map((s) => s.ticketCount)),
    frameFraction: stats(samples.map((s) => s.frameFraction)),
    aspect: stats(samples.map((s) => s.aspect)),
    maxCornerDeviationDeg: stats(samples.map((s) => s.maxCornerDeviationDeg)),
    sideSymmetry: stats(samples.map(sideSymmetry)),
    qrContrast: stats(samples.map((s) => s.qrContrast)),
    orientationConfidence: stats(samples.map((s) => s.orientationConfidence)),
    blurVariance: stats(samples.map((s) => s.blurVariance)),
    meanLuma: stats(samples.map((s) => s.meanLuma)),
    clippedFraction: stats(samples.map((s) => s.clippedFraction)),
    motion: stats(samples.map((s) => s.motion)),
  };

  const recommendations: ThresholdRecommendation[] = RECOMMENDATIONS.map((spec) => {
    const observed = metricStats[spec.metric];
    if (!observed || observed.n === 0) {
      return {
        threshold: spec.threshold,
        observedMin: 0,
        observedMax: 0,
        suggested: null,
        note: spec.direction === "at-least" ? "must be ≥ observed min" : "must be ≤ observed max",
      };
    }
    const bound = spec.direction === "at-least" ? observed.min : observed.max;
    return {
      threshold: spec.threshold,
      observedMin: observed.min,
      observedMax: observed.max,
      suggested: round(bound * spec.margin),
      note:
        spec.direction === "at-least"
          ? "below this → rejected; keep it ≤ observed min"
          : "above this → rejected; keep it ≥ observed max",
    };
  });

  const framed = samples.filter((s) => s.ticketCount === 1).length;
  const seconds = samples.length === 0 ? 0 : round((samples[samples.length - 1]!.at - samples[0]!.at) / 1000, 1);

  return { seconds, samples: samples.length, framed, stats: metricStats, recommendations };
}
