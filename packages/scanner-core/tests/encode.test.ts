import { describe, expect, it } from "vitest";

import { ENCODE_LADDER, captureDimensions, nextEncodeStep } from "../src/encode";
import { DEFAULT_THRESHOLDS } from "../src/thresholds";

describe("encode ladder", () => {
  it("gives away quality before resolution", () => {
    // The first rungs hold full resolution; only once quality alone has failed
    // does the capture start losing pixels off a child's handwriting.
    const fullResolution = ENCODE_LADDER.filter((step) => step.scale === 1);
    expect(fullResolution.length).toBeGreaterThanOrEqual(3);
    expect(ENCODE_LADDER[0]!.scale).toBe(1);
    expect(ENCODE_LADDER[1]!.scale).toBe(1);
  });

  it("never increases quality or scale as it descends", () => {
    for (let i = 1; i < ENCODE_LADDER.length; i += 1) {
      expect(ENCODE_LADDER[i]!.quality).toBeLessThanOrEqual(ENCODE_LADDER[i - 1]!.quality);
      expect(ENCODE_LADDER[i]!.scale).toBeLessThanOrEqual(ENCODE_LADDER[i - 1]!.scale);
    }
  });

  it("keeps the last rung legible rather than merely small", () => {
    const last = ENCODE_LADDER[ENCODE_LADDER.length - 1]!;
    expect(last.scale).toBeGreaterThanOrEqual(0.6);
    expect(last.quality).toBeGreaterThanOrEqual(0.4);

    const { width } = captureDimensions(3000, 4000, DEFAULT_THRESHOLDS.captureLongEdge, last.scale);
    // Even fully degraded, the ticket's short edge stays above 700 px.
    expect(width).toBeGreaterThan(700);
  });

  it("runs out rather than looping forever", () => {
    expect(nextEncodeStep(0)).toEqual(ENCODE_LADDER[0]);
    expect(nextEncodeStep(ENCODE_LADDER.length)).toBeNull();
    expect(nextEncodeStep(99)).toBeNull();
  });
});

describe("capture dimensions", () => {
  it("clamps the long edge and keeps the aspect ratio", () => {
    const { width, height } = captureDimensions(4032, 3024, 1600);
    expect(width).toBe(1600);
    expect(height).toBe(1200);
  });

  it("handles portrait frames by their own long edge", () => {
    const { width, height } = captureDimensions(1080, 1920, 1600);
    expect(height).toBe(1600);
    expect(width).toBe(900);
  });

  it("never upscales a camera that is already smaller than the target", () => {
    expect(captureDimensions(640, 480, 1600)).toEqual({ width: 640, height: 480 });
  });

  it("survives a zero-sized source instead of returning NaN", () => {
    expect(captureDimensions(0, 0, 1600)).toEqual({ width: 0, height: 0 });
  });
});
