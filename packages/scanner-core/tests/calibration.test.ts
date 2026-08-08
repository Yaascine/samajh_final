import { describe, expect, it } from "vitest";

import {
  collectCalibrationSample,
  summarizeCalibration,
  type CalibrationSample,
} from "../src/calibration";
import type { AnalyzeResult } from "../src/analyze";
import { ticketQuad } from "./helpers";

const BASE_SAMPLE: CalibrationSample = {
  at: 0,
  markerCount: 4,
  candidateCount: 4,
  ticketCount: 1,
  frameFraction: 0.5,
  aspect: 0.67,
  maxCornerDeviationDeg: 3,
  horizontalSymmetry: 0.95,
  verticalSymmetry: 0.93,
  qrContrast: 0.7,
  orientationConfidence: 0.8,
  blurVariance: 800,
  meanLuma: 150,
  clippedFraction: 0.01,
  motion: 0.005,
  rejections: [],
};

function sample(overrides: Partial<CalibrationSample>): CalibrationSample {
  return { ...BASE_SAMPLE, ...overrides };
}

describe("summarizeCalibration", () => {
  it("reports per-metric min/mean/max over the measured frames", () => {
    const summary = summarizeCalibration([
      sample({ at: 0, frameFraction: 0.4, qrContrast: 0.5 }),
      sample({ at: 180, frameFraction: 0.5, qrContrast: 0.7 }),
      sample({ at: 360, frameFraction: 0.6, qrContrast: 0.9 }),
    ]);

    expect(summary.samples).toBe(3);
    expect(summary.framed).toBe(3);
    expect(summary.stats.frameFraction).toEqual({ n: 3, min: 0.4, mean: 0.5, max: 0.6 });
    expect(summary.stats.qrContrast?.n).toBe(3);
    expect(summary.stats.qrContrast?.min).toBeCloseTo(0.5, 6);
    expect(summary.stats.qrContrast?.mean).toBeCloseTo(0.7, 6);
    expect(summary.stats.qrContrast?.max).toBe(0.9);
  });

  it("keeps frames without a ticket out of the ticket-metric stats", () => {
    const summary = summarizeCalibration([
      sample({ at: 0, ticketCount: 0, frameFraction: null }),
      sample({ at: 180, frameFraction: 0.5 }),
    ]);

    expect(summary.framed).toBe(1);
    expect(summary.stats.frameFraction?.n).toBe(1);
    // markerCount is measured even with no ticket.
    expect(summary.stats.markerCount?.n).toBe(2);
  });

  it("recommends a floor below the observed minimum and a ceiling above the max", () => {
    const summary = summarizeCalibration([
      sample({ at: 0, frameFraction: 0.31, qrContrast: 0.35 }),
      sample({ at: 180, frameFraction: 0.34, qrContrast: 0.4 }),
    ]);

    const frame = summary.recommendations.find((r) => r.threshold === "minFrameFraction")!;
    const qr = summary.recommendations.find((r) => r.threshold === "minQrContrast")!;

    expect(frame.observedMin).toBe(0.31);
    expect(frame.suggested).toBeLessThan(0.31);
    expect(qr.observedMin).toBe(0.35);
    expect(qr.suggested).toBeLessThan(0.35);
  });

  it("recommends a stability ceiling above the observed motion", () => {
    const summary = summarizeCalibration([
      sample({ at: 0, motion: 0.008 }),
      sample({ at: 180, motion: 0.012 }),
    ]);

    const motion = summary.recommendations.find((r) => r.threshold === "stabilityMotionFraction")!;
    expect(motion.observedMax).toBe(0.012);
    expect(motion.suggested).toBeGreaterThan(0.012);
  });

  it("marks metrics that were never measured as unmeasurable rather than zero", () => {
    const summary = summarizeCalibration([
      sample({ at: 0, ticketCount: 0, frameFraction: null, blurVariance: null }),
    ]);

    expect(summary.stats.frameFraction).toBeNull();
    const blur = summary.recommendations.find((r) => r.threshold === "minLaplacianVariance")!;
    expect(blur.suggested).toBeNull();
  });

  it("reports the recording window from the first to the last sample", () => {
    const summary = summarizeCalibration([
      sample({ at: 0 }),
      sample({ at: 1000 }),
      sample({ at: 2000 }),
    ]);
    expect(summary.seconds).toBe(2);
  });

  it("returns an empty summary for no samples", () => {
    const summary = summarizeCalibration([]);
    expect(summary.samples).toBe(0);
    expect(summary.framed).toBe(0);
    expect(summary.recommendations).toHaveLength(0);
  });
});

describe("collectCalibrationSample", () => {
  function analyse(overrides: Partial<AnalyzeResult> = {}): AnalyzeResult {
    const ticket = overrides.ticket;
    return {
      tickets: overrides.tickets ?? (ticket ? [ticket] : []),
      ticket: ticket ?? null,
      markerCount: overrides.markerCount ?? (ticket ? 4 : 0),
      blur: overrides.blur ?? null,
      brightness: overrides.brightness ?? null,
      rejections: overrides.rejections ?? [],
      acceptable: false,
      elapsedMs: 5,
      detection: {
        tickets: [],
        candidates: [],
        markerCount: overrides.markerCount ?? 0,
        cornerCount: 0,
        rejectedQuads: [],
        inkThreshold: 120,
        preCapCandidateCount: 0,
        trace: null,
      },
      ...overrides,
    };
  }

  it("copies every gate value out of the analysis, uninterpreted", () => {
    const ticket = ticketQuad({
      frameFraction: 0.42,
      perspective: {
        maxCornerDeviationDeg: 4,
        horizontalSymmetry: 0.94,
        verticalSymmetry: 0.92,
        aspect: 0.671,
      },
      orientationConfidence: 0.77,
      qrContrast: 0.66,
    });

    const sample = collectCalibrationSample(
      analyse({
        ticket,
        tickets: [ticket],
        markerCount: 4,
        blur: { variance: 620, samples: 4000 },
        brightness: { meanLuma: 138, darkFraction: 0.01, clippedFraction: 0.02, samples: 4000 },
        rejections: ["TOO_SKEWED"],
        detection: {
          tickets: [ticket],
          candidates: [{ area: 100, minX: 0, minY: 0, maxX: 10, maxY: 10, centroid: { x: 5, y: 5 }, touchesBorder: false, aspect: 1, fill: 0.9, score: 0.8 }],
          markerCount: 4,
          cornerCount: 4,
          rejectedQuads: [],
          inkThreshold: 120,
          preCapCandidateCount: 0,
          trace: null,
        },
      }),
      0.011,
      42,
    );

    expect(sample.frameFraction).toBe(0.42);
    expect(sample.aspect).toBeCloseTo(0.671, 3);
    expect(sample.maxCornerDeviationDeg).toBe(4);
    expect(sample.blurVariance).toBe(620);
    expect(sample.meanLuma).toBe(138);
    expect(sample.clippedFraction).toBe(0.02);
    expect(sample.motion).toBe(0.011);
    expect(sample.at).toBe(42);
    expect(sample.candidateCount).toBe(1);
    expect(sample.rejections).toEqual(["TOO_SKEWED"]);
  });
});
