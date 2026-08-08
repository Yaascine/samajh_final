import { describe, expect, it } from "vitest";

import {
  initialContext,
  reduce,
  type ScannerContext,
  type ScannerEvent,
} from "../src/machine";
import { DEFAULT_THRESHOLDS, withThresholds } from "../src/thresholds";
import { emptyFrame, frame, rect, shift, ticketQuad } from "./helpers";

const T = DEFAULT_THRESHOLDS;

function run(events: ScannerEvent[], start = initialContext()): ScannerContext {
  return events.reduce((ctx, event) => reduce(ctx, event), start);
}

/** Machine sitting in SEARCHING with a live camera. */
function live(): ScannerContext {
  return run([
    { type: "REQUEST_PERMISSION" },
    { type: "PERMISSION_GRANTED" },
    { type: "CAMERA_READY" },
  ]);
}

/** Feed n identical frames spaced `stepMs` apart, starting at `from`. */
function holdStill(
  context: ScannerContext,
  count: number,
  stepMs: number,
  from = 1000,
): ScannerContext {
  const quad = rect(100, 60, 280, 396);
  let ctx = context;
  for (let i = 0; i < count; i += 1) {
    ctx = reduce(ctx, {
      type: "FRAME",
      analysis: frame({ ticket: ticketQuad({ quad }) }),
      at: from + i * stepMs,
    });
  }
  return ctx;
}

describe("startup path", () => {
  it("walks IDLE → REQUESTING_PERMISSION → INITIALIZING_CAMERA → SEARCHING", () => {
    expect(initialContext().state).toBe("IDLE");
    const requested = reduce(initialContext(), { type: "REQUEST_PERMISSION" });
    expect(requested.state).toBe("REQUESTING_PERMISSION");
    const granted = reduce(requested, { type: "PERMISSION_GRANTED" });
    expect(granted.state).toBe("INITIALIZING_CAMERA");
    expect(reduce(granted, { type: "CAMERA_READY" }).state).toBe("SEARCHING");
  });

  it("records the specific failure, not just that something went wrong", () => {
    const denied = reduce(initialContext(), {
      type: "PERMISSION_FAILED",
      failure: "insecure-context",
    });
    expect(denied.state).toBe("PERMISSION_DENIED");
    expect(denied.failure).toBe("insecure-context");
  });

  it("separates a camera that fails after permission from a denied prompt", () => {
    const ctx = reduce(live(), { type: "CAMERA_FAILED", failure: "camera-busy" });
    expect(ctx.state).toBe("CAMERA_ERROR");
    expect(ctx.failure).toBe("camera-busy");
  });
});

describe("framing and quality gates", () => {
  it("stays in SEARCHING while no ticket is visible", () => {
    const ctx = reduce(live(), { type: "FRAME", analysis: emptyFrame(), at: 100 });
    expect(ctx.state).toBe("SEARCHING");
    expect(ctx.rejections).toEqual(["NO_TICKET"]);
  });

  it("reports PAPERS_DETECTED when a quad exists but framing is wrong", () => {
    const ctx = reduce(live(), {
      type: "FRAME",
      analysis: frame({ rejections: ["TOO_FAR"] }),
      at: 100,
    });
    expect(ctx.state).toBe("PAPERS_DETECTED");
    expect(ctx.rejections).toEqual(["TOO_FAR"]);
  });

  it("treats more than one ticket as a framing problem, not a capture", () => {
    const two = [ticketQuad(), ticketQuad({ quad: rect(400, 60, 280, 396) })];
    const ctx = reduce(live(), {
      type: "FRAME",
      analysis: frame({ tickets: two, rejections: ["MULTIPLE_TICKETS"] }),
      at: 100,
    });
    expect(ctx.state).toBe("PAPERS_DETECTED");
    expect(ctx.holdMs).toBe(0);
  });

  it("reaches CHECKING_QUALITY when framing passes but the picture does not", () => {
    const ctx = reduce(live(), {
      type: "FRAME",
      analysis: frame({ rejections: ["BLURRY"] }),
      at: 100,
    });
    expect(ctx.state).toBe("CHECKING_QUALITY");
    expect(ctx.holdMs).toBe(0);
  });

  it("never captures from CHECKING_QUALITY however long the paper is held", () => {
    let ctx = live();
    const quad = rect(100, 60, 280, 396);
    for (let i = 0; i < 40; i += 1) {
      ctx = reduce(ctx, {
        type: "FRAME",
        analysis: frame({ ticket: ticketQuad({ quad }), rejections: ["TOO_DARK"] }),
        at: 1000 + i * 180,
      });
    }
    expect(ctx.state).toBe("CHECKING_QUALITY");
    expect(ctx.capturedCount).toBe(0);
  });
});

describe("stability timer", () => {
  it("does not capture before the hold window elapses", () => {
    // 4 frames × 180 ms = 540 ms of stillness, under the 800 ms requirement.
    const ctx = holdStill(live(), 4, 180);
    expect(ctx.state).toBe("HOLD_STEADY");
    expect(ctx.holdMs).toBeLessThan(T.holdSteadyMs);
    expect(ctx.holdProgress).toBeGreaterThan(0);
    expect(ctx.holdProgress).toBeLessThan(1);
  });

  it("captures once the ticket has been still for the full hold window", () => {
    const ctx = holdStill(live(), 7, 180);
    expect(ctx.state).toBe("CAPTURING");
    expect(ctx.holdProgress).toBe(1);
    expect(ctx.rejections).toEqual([]);
  });

  it("restarts the timer when the ticket moves", () => {
    let ctx = holdStill(live(), 4, 180);
    expect(ctx.holdMs).toBeGreaterThan(0);

    // A shove well beyond the motion tolerance.
    ctx = reduce(ctx, {
      type: "FRAME",
      analysis: frame({ ticket: ticketQuad({ quad: shift(rect(100, 60, 280, 396), 40, 0) }) }),
      at: 2000,
    });
    expect(ctx.state).toBe("HOLD_STEADY");
    expect(ctx.holdMs).toBe(0);
  });

  it("tolerates jitter below the motion threshold", () => {
    const base = rect(100, 60, 280, 396);
    let ctx = live();
    for (let i = 0; i < 8; i += 1) {
      // ±1 px on a ~485 px diagonal is 0.2%, inside the 1.6% tolerance.
      const quad = shift(base, i % 2 === 0 ? 0 : 1, 0);
      ctx = reduce(ctx, {
        type: "FRAME",
        analysis: frame({ ticket: ticketQuad({ quad }) }),
        at: 1000 + i * 180,
      });
    }
    expect(ctx.state).toBe("CAPTURING");
  });

  it("clamps a stalled frame so one long gap cannot satisfy the hold window", () => {
    // Two frames 5 s apart. Unclamped this is 5000 ms of "stillness" and would
    // fire an automatic capture from a backgrounded tab.
    const quad = rect(100, 60, 280, 396);
    let ctx = live();
    ctx = reduce(ctx, { type: "FRAME", analysis: frame({ ticket: ticketQuad({ quad }) }), at: 1000 });
    ctx = reduce(ctx, { type: "FRAME", analysis: frame({ ticket: ticketQuad({ quad }) }), at: 6000 });
    expect(ctx.state).toBe("HOLD_STEADY");
    expect(ctx.holdMs).toBe(T.analysisIntervalMs * 4);
    expect(ctx.holdMs).toBeLessThan(T.holdSteadyMs);
  });

  it("honours a shortened hold window from thresholds", () => {
    const fast = withThresholds({ holdSteadyMs: 200 });
    const quad = rect(100, 60, 280, 396);
    let ctx = live();
    for (let i = 0; i < 3; i += 1) {
      ctx = reduce(
        ctx,
        { type: "FRAME", analysis: frame({ ticket: ticketQuad({ quad }) }), at: 1000 + i * 180 },
        fast,
      );
    }
    expect(ctx.state).toBe("CAPTURING");
  });
});

describe("capture, removal and cooldown", () => {
  const capture = { id: "c1", hash: "ffff0000ffff0000", ticketId: "T-4KQ7BM", byteSize: 91_000 };

  it("runs CAPTURING → PROCESSING_CAPTURE → CAPTURED → WAITING_FOR_REMOVAL", () => {
    let ctx = holdStill(live(), 7, 180);
    expect(ctx.state).toBe("CAPTURING");

    ctx = reduce(ctx, { type: "FRAME_GRABBED", at: 3000 });
    expect(ctx.state).toBe("PROCESSING_CAPTURE");

    ctx = reduce(ctx, { type: "CAPTURE_SUCCEEDED", capture, at: 3200 });
    expect(ctx.state).toBe("CAPTURED");
    expect(ctx.capturedCount).toBe(1);
    expect(ctx.lastCapture).toEqual(capture);

    ctx = reduce(ctx, { type: "CONFIRMATION_ELAPSED" });
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");
  });

  it("ignores frames while capturing and encoding", () => {
    let ctx = holdStill(live(), 7, 180);
    const capturing = ctx.state;
    ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 3000 });
    expect(ctx.state).toBe(capturing);

    ctx = reduce(ctx, { type: "FRAME_GRABBED", at: 3050 });
    ctx = reduce(ctx, { type: "FRAME", analysis: frame(), at: 3100 });
    expect(ctx.state).toBe("PROCESSING_CAPTURE");
  });

  it("will not re-arm while the same ticket is still in view", () => {
    let ctx = run(
      [
        { type: "FRAME_GRABBED", at: 3000 },
        { type: "CAPTURE_SUCCEEDED", capture, at: 3200 },
        { type: "CONFIRMATION_ELAPSED" },
      ],
      holdStill(live(), 7, 180),
    );
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");

    for (let i = 0; i < 20; i += 1) {
      ctx = reduce(ctx, { type: "FRAME", analysis: frame(), at: 4000 + i * 180 });
    }
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");
    expect(ctx.capturedCount).toBe(1);
  });

  it("requires several consecutive empty frames before accepting removal", () => {
    let ctx = run(
      [
        { type: "FRAME_GRABBED", at: 3000 },
        { type: "CAPTURE_SUCCEEDED", capture, at: 3200 },
        { type: "CONFIRMATION_ELAPSED" },
      ],
      holdStill(live(), 7, 180),
    );

    ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 4000 });
    ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 4180 });
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");
    expect(ctx.emptyFrames).toBe(2);

    // A hand passing over the marker resets the count rather than counting as
    // the paper having been taken away.
    ctx = reduce(ctx, { type: "FRAME", analysis: frame(), at: 4360 });
    expect(ctx.emptyFrames).toBe(0);
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");

    for (let i = 0; i < T.removalFramesRequired; i += 1) {
      ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 4540 + i * 180 });
    }
    expect(ctx.state).toBe("COOLDOWN");
  });

  it("stays in COOLDOWN until the quiet period expires, then searches", () => {
    let ctx: ScannerContext = {
      ...initialContext(),
      state: "COOLDOWN",
      cooldownUntil: 5000,
    };
    ctx = reduce(ctx, { type: "FRAME", analysis: frame(), at: 4800 });
    expect(ctx.state).toBe("COOLDOWN");
    ctx = reduce(ctx, { type: "FRAME", analysis: frame(), at: 5000 });
    expect(ctx.state).toBe("SEARCHING");
  });

  it("sends a duplicate through the removal gate so it cannot loop", () => {
    let ctx = holdStill(live(), 7, 180);
    ctx = reduce(ctx, { type: "FRAME_GRABBED", at: 3000 });
    ctx = reduce(ctx, { type: "CAPTURE_DUPLICATE", at: 3100 });
    expect(ctx.state).toBe("WAITING_FOR_REMOVAL");
    expect(ctx.rejections).toEqual(["DUPLICATE"]);
    expect(ctx.duplicateCount).toBe(1);
    expect(ctx.capturedCount).toBe(0);
  });

  it("returns straight to SEARCHING when a capture fails, with the reason kept", () => {
    let ctx = holdStill(live(), 7, 180);
    ctx = reduce(ctx, { type: "FRAME_GRABBED", at: 3000 });
    ctx = reduce(ctx, { type: "CAPTURE_FAILED", error: "encode failed", at: 3100 });
    // Nothing was stored, so there is nothing to remove.
    expect(ctx.state).toBe("SEARCHING");
    expect(ctx.lastError).toBe("encode failed");
    expect(ctx.holdMs).toBe(0);
  });

  it("scans a second ticket after a full cycle", () => {
    let ctx = run(
      [
        { type: "FRAME_GRABBED", at: 3000 },
        { type: "CAPTURE_SUCCEEDED", capture, at: 3200 },
        { type: "CONFIRMATION_ELAPSED" },
      ],
      holdStill(live(), 7, 180),
    );
    for (let i = 0; i < T.removalFramesRequired; i += 1) {
      ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 4000 + i * 180 });
    }
    expect(ctx.state).toBe("COOLDOWN");
    ctx = reduce(ctx, { type: "FRAME", analysis: emptyFrame(), at: 9000 });
    expect(ctx.state).toBe("SEARCHING");

    ctx = holdStill(ctx, 7, 180, 10_000);
    expect(ctx.state).toBe("CAPTURING");
  });
});

describe("manual shutter", () => {
  it("fires only once every automatic gate has already passed", () => {
    const searching = reduce(live(), { type: "SHUTTER", at: 100 });
    expect(searching.state).toBe("SEARCHING");

    const blurry = reduce(
      reduce(live(), { type: "FRAME", analysis: frame({ rejections: ["BLURRY"] }), at: 100 }),
      { type: "SHUTTER", at: 200 },
    );
    expect(blurry.state).toBe("CHECKING_QUALITY");

    const holding = reduce(holdStill(live(), 3, 180), { type: "SHUTTER", at: 2000 });
    expect(holding.state).toBe("CAPTURING");
  });
});

describe("reset", () => {
  it("clears counters and returns to IDLE", () => {
    const ctx = reduce(holdStill(live(), 7, 180), { type: "RESET" });
    expect(ctx).toEqual(initialContext());
  });
});
