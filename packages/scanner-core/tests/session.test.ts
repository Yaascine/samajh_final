import "fake-indexeddb/auto";

import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { analyzeFrame } from "../src/analyze";
import { DuplicateRegistry, hammingDistance, perceptualHash } from "../src/dedupe";
import { detectTickets, templateMarkerCentres } from "../src/detect";
import { applyHomography, distance, scaleHomography } from "../src/geometry";
import { initialContext, reduce, type ScannerContext } from "../src/machine";
import { CaptureQueue } from "../src/queue";
import { DEFAULT_THRESHOLDS } from "../src/thresholds";
import type { Gray, Quad } from "../src/types";
import { TEMPLATE, renderTicket } from "./render";

const T = DEFAULT_THRESHOLDS;
const STEP = T.analysisIntervalMs;

const QUAD: Quad = [
  { x: 70, y: 40 },
  { x: 410, y: 40 },
  { x: 410, y: 520 },
  { x: 70, y: 520 },
];

/**
 * A whole scanning session, driven by rendered frames rather than hand-built
 * analysis objects.
 *
 * The unit suites prove each piece in isolation; this one proves the pieces
 * agree with each other — that a real image of a real template, pushed through
 * detection and the gates, actually moves the machine to CAPTURING, and that
 * the same paper left on the desk afterwards does not scan itself forty times.
 */
class Harness {
  context: ScannerContext = initialContext();
  clock = 1_000;
  readonly registry = new DuplicateRegistry(T);
  readonly captures: Array<{ id: string; hash: string }> = [];

  constructor(readonly queue: CaptureQueue) {}

  start(): void {
    this.context = reduce(this.context, { type: "REQUEST_PERMISSION" });
    this.context = reduce(this.context, { type: "PERMISSION_GRANTED" });
    this.context = reduce(this.context, { type: "CAMERA_READY" });
  }

  /** Feed `count` frames of the same image, `STEP` ms apart. */
  async show(gray: Gray, count: number, captureGray?: Gray): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      this.clock += STEP;
      const analysis = analyzeFrame(gray, TEMPLATE, T);
      this.context = reduce(
        this.context,
        { type: "FRAME", analysis, at: this.clock },
        T,
      );
      if (this.context.state === "CAPTURING") {
        await this.capture(gray, analysis.ticket!.homography, captureGray);
      }
      if (this.context.state === "CAPTURED") {
        this.context = reduce(this.context, { type: "CONFIRMATION_ELAPSED" });
      }
    }
  }

  /** What the browser does between CAPTURING and CAPTURED. */
  private async capture(
    gray: Gray,
    homography: Parameters<typeof perceptualHash>[1],
    captureGray?: Gray,
  ): Promise<void> {
    this.clock += 40;
    this.context = reduce(this.context, { type: "FRAME_GRABBED", at: this.clock });

    // Hashing happens on the full-resolution capture, reached by rescaling the
    // homography solved at analysis resolution.
    const target = captureGray ?? gray;
    const scaled = scaleHomography(
      homography,
      target.width / gray.width,
      target.height / gray.height,
    );
    const hash = perceptualHash(target, scaled, TEMPLATE.qr);

    const verdict = this.registry.check({ hash, ticketId: null, at: this.clock });
    if (verdict.duplicate) {
      this.context = reduce(this.context, { type: "CAPTURE_DUPLICATE", at: this.clock });
      return;
    }

    const record = await this.queue.enqueue({
      sessionId: 1,
      capturedAt: this.clock,
      blob: new Blob([new Uint8Array(96 * 1024)], { type: "image/webp" }),
      byteSize: 96 * 1024,
      width: target.width,
      height: target.height,
      hash,
      ticketId: null,
      quality: null,
    });
    this.registry.remember({ hash, ticketId: null, at: this.clock });
    this.captures.push({ id: record.id, hash });

    this.context = reduce(this.context, {
      type: "CAPTURE_SUCCEEDED",
      capture: { id: record.id, hash, ticketId: null, byteSize: 96 * 1024 },
      at: this.clock,
    });
  }
}

let harness: Harness;
let empty: Gray;
let ticketA: Gray;
let ticketAHiRes: Gray;
let ticketB: Gray;

beforeEach(async () => {
  const queue = new CaptureQueue(new IDBFactory(), `session-${Math.random()}`);
  await queue.open();
  harness = new Harness(queue);
  harness.start();
});

// Rendered once: reusing the identical frame is exactly "held perfectly still".
empty = renderTicket({ quad: QUAD, width: 480, height: 640, desk: 118, occlude: [
  { x: 0, y: 0, width: 1000, height: 1414 },
] });
ticketA = renderTicket({ quad: QUAD, qrSeed: 11 });
ticketAHiRes = renderTicket({ quad: QUAD.map((p) => ({ x: p.x * 2, y: p.y * 2 })) as unknown as Quad, width: 960, height: 1280, qrSeed: 11 });
ticketB = renderTicket({ quad: QUAD, qrSeed: 26 });

describe("a scanning session", () => {
  it("sees nothing on an empty desk", async () => {
    await harness.show(empty, 4);
    expect(harness.context.state).toBe("SEARCHING");
    expect(harness.captures).toHaveLength(0);
  });

  it("captures a ticket held steady, without a shutter press", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 8, ticketAHiRes);

    expect(harness.captures).toHaveLength(1);
    expect(harness.context.capturedCount).toBe(1);
    expect(harness.context.state).toBe("WAITING_FOR_REMOVAL");
  });

  it("does not capture a ticket shown only briefly", async () => {
    await harness.show(empty, 2);
    // Three frames is 540 ms — under the 800 ms hold.
    await harness.show(ticketA, 3, ticketAHiRes);
    expect(harness.captures).toHaveLength(0);
    expect(harness.context.state).toBe("HOLD_STEADY");
  });

  it("captures the same paper exactly once, however long it is left there", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 40, ticketAHiRes);

    expect(harness.captures).toHaveLength(1);
    expect(harness.context.state).toBe("WAITING_FOR_REMOVAL");
    expect(await harness.queue.all()).toHaveLength(1);
  });

  it("re-arms only after the ticket has left the frame", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 8, ticketAHiRes);
    expect(harness.context.state).toBe("WAITING_FOR_REMOVAL");

    await harness.show(empty, T.removalFramesRequired);
    expect(harness.context.state).toBe("COOLDOWN");

    await harness.show(empty, 6);
    expect(harness.context.state).toBe("SEARCHING");
  });

  it("scans a second, different ticket", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 8, ticketAHiRes);
    await harness.show(empty, 8);
    await harness.show(ticketB, 8);

    expect(harness.captures).toHaveLength(2);
    expect(harness.context.capturedCount).toBe(2);
    expect(
      hammingDistance(harness.captures[0]!.hash, harness.captures[1]!.hash),
    ).toBeGreaterThan(T.duplicateHammingMax);
  });

  it("refuses the same ticket when it comes round a second time", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 8, ticketAHiRes);
    await harness.show(empty, 8);
    await harness.show(ticketA, 8, ticketAHiRes);

    expect(harness.captures).toHaveLength(1);
    expect(harness.context.duplicateCount).toBe(1);
    expect(harness.context.rejections).toEqual(["DUPLICATE"]);
    // The duplicate still has to be taken off the desk, or it would retrigger.
    expect(harness.context.state).toBe("WAITING_FOR_REMOVAL");
  });

  it("stores every capture before anything is uploaded", async () => {
    await harness.show(empty, 2);
    await harness.show(ticketA, 8, ticketAHiRes);
    await harness.show(empty, 8);
    await harness.show(ticketB, 8);

    const stored = await harness.queue.all();
    expect(stored).toHaveLength(2);
    for (const record of stored) {
      expect(record.status).toBe("PENDING_UPLOAD");
      expect(record.blob.size).toBeGreaterThan(0);
    }
  });

  it("will not capture a ticket the gates have rejected", async () => {
    const dark = renderTicket({ quad: QUAD, qrSeed: 11, exposure: -190 });
    await harness.show(empty, 2);
    await harness.show(dark, 20);

    expect(harness.captures).toHaveLength(0);
    expect(harness.context.state).toBe("PAPERS_DETECTED");
  });
});

describe("homography rescaling", () => {
  it("aims a capture-resolution homography at the same printed region", () => {
    const analysisTicket = detectTickets(ticketA, TEMPLATE, T).tickets[0]!;
    const captureTicket = detectTickets(ticketAHiRes, TEMPLATE, T).tickets[0]!;
    const rescaled = scaleHomography(analysisTicket.homography, 2, 2);

    // Corners measured at 480 px carry about two pixels of error, which the
    // rescale doubles. Anything beyond that would mean the rescale itself is
    // wrong rather than merely inheriting detection's precision.
    for (const centre of templateMarkerCentres(TEMPLATE)) {
      const viaRescale = applyHomography(rescaled, centre);
      const viaDirect = applyHomography(captureTicket.homography, centre);
      expect(distance(viaRescale, viaDirect)).toBeLessThan(6);
    }
  });

  it("still identifies the ticket after rescaling", () => {
    // Production always hashes through the rescaled analysis homography, so
    // what matters is not that the two routes agree bit for bit, but that the
    // rescaled one lands on the right code — far nearer this ticket than a
    // different one.
    const analysisTicket = detectTickets(ticketA, TEMPLATE, T).tickets[0]!;
    const captureTicket = detectTickets(ticketAHiRes, TEMPLATE, T).tickets[0]!;

    const viaRescale = perceptualHash(
      ticketAHiRes,
      scaleHomography(analysisTicket.homography, 2, 2),
      TEMPLATE.qr,
    );
    const viaDirect = perceptualHash(ticketAHiRes, captureTicket.homography, TEMPLATE.qr);
    const otherTicket = detectTickets(ticketB, TEMPLATE, T).tickets[0]!;
    const other = perceptualHash(ticketB, otherTicket.homography, TEMPLATE.qr);

    const sameTicket = hammingDistance(viaRescale, viaDirect);
    const differentTicket = hammingDistance(viaRescale, other);
    expect(sameTicket).toBeLessThan(differentTicket);
    expect(sameTicket).toBeLessThan(16);
  });
});
