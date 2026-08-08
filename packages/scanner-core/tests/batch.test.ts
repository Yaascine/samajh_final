import { describe, expect, it } from "vitest";

import {
  analyzeBatchFrame,
  quadsOverlap,
  type BatchAnalysis,
} from "../src/batch";
import { initialBatchContext, reduceBatch } from "../src/batch-machine";
import { DEFAULT_THRESHOLDS } from "../src/thresholds";
import { detectTickets } from "../src/detect";
import { rectifyTicketGray } from "../src/warp";
import type { Quad, TicketQuad } from "../src/types";
import { IDENTITY_H, rect, ticketQuad } from "./helpers";
import { renderTickets, TEMPLATE } from "./render";

const T = DEFAULT_THRESHOLDS;

function grid(count: number, height = 720): Quad[] {
  const columns = 3;
  const ticketWidth = 190;
  const ticketHeight = 269;
  const xs = [30, 385, 740];
  const ys = [20, height - ticketHeight - 20];
  return Array.from({ length: count }, (_, index) => {
    const x = xs[index % columns]!;
    const y = ys[Math.floor(index / columns)]!;
    return rect(x, y, ticketWidth, ticketHeight);
  });
}

function batchFrame(tickets: TicketQuad[], acceptable = true): BatchAnalysis {
  return {
    tickets,
    perTicket: tickets.map((ticket, index) => ({
      index,
      ticket,
      blur: { variance: 500, samples: 100 },
      brightness: { meanLuma: 180, darkFraction: 0.1, clippedFraction: 0, samples: 100 },
      rejections: [],
      acceptable: true,
    })),
    markerCount: tickets.length * 4,
    rejections: acceptable ? [] : ["OVERLAPPING_TICKETS"],
    acceptable,
    elapsedMs: 1,
    detection: {
      tickets,
      candidates: [], markerCount: tickets.length * 4, cornerCount: tickets.length * 4,
      rejectedQuads: [], inkThreshold: 100, preCapCandidateCount: tickets.length * 4, trace: null,
    },
  };
}

describe("batch rendered fixtures", () => {
  for (const count of [2, 3, 4, 5]) {
    it(`accepts ${count} spatially distinct rendered tickets`, () => {
      const gray = renderTickets(grid(count), { width: 960, height: 720, noise: 0 });
      const result = analyzeBatchFrame(gray, TEMPLATE, T);
      expect(result.tickets).toHaveLength(count);
      expect(result.perTicket).toHaveLength(count);
      expect(result.rejections).not.toContain("MULTIPLE_TICKETS");
      expect(result.acceptable).toBe(true);
    });
  }

  it("rejects more than five tickets", () => {
    const gray = renderTickets(grid(6), { width: 960, height: 720, noise: 0 });
    const result = analyzeBatchFrame(gray, TEMPLATE, T);
    expect(result.tickets).toHaveLength(6);
    expect(result.rejections).toContain("TOO_MANY_TICKETS");
    expect(result.acceptable).toBe(false);
  });

  it("does not report multiple tickets for duplicate quads from one paper", () => {
    const gray = renderTickets([rect(220, 80, 300, 424)], { width: 720, height: 600 });
    const result = analyzeBatchFrame(gray, TEMPLATE, T);
    expect(result.tickets).toHaveLength(1);
    expect(result.rejections).toEqual(["BATCH_REQUIRES_2"]);
  });

  it("independently perspective-corrects every ticket", () => {
    const gray = renderTickets(grid(3), { width: 960, height: 720, noise: 0 });
    const result = analyzeBatchFrame(gray, TEMPLATE, T);
    const corrected = result.tickets.map((ticket) =>
      rectifyTicketGray(gray, ticket.homography, TEMPLATE, 360),
    );
    expect(corrected).toHaveLength(3);
    for (const page of corrected) {
      expect(page.width).toBe(360);
      expect(page.height).toBe(Math.round(360 * 1414 / 1000));
      expect(detectTickets(page, TEMPLATE, T).tickets).toHaveLength(1);
    }
  });

  it("rejects a partially cut-off paper", () => {
    const gray = renderTickets(
      [rect(80, 80, 220, 311), rect(430, 80, 220, 311), rect(-80, 420, 220, 311)],
      { width: 720, height: 800 },
    );
    const result = analyzeBatchFrame(gray, TEMPLATE, T);
    expect(result.rejections).toContain("PARTIAL_TICKET");
    expect(result.acceptable).toBe(false);
  });
});

describe("batch geometry", () => {
  it("rejects overlapping quads and permits separated ones", () => {
    expect(quadsOverlap(rect(10, 10, 100, 140), rect(80, 40, 100, 140))).toBe(true);
    expect(quadsOverlap(rect(10, 10, 100, 140), rect(130, 10, 100, 140))).toBe(false);
  });
});

describe("batch stability machine", () => {
  const a = ticketQuad({ quad: rect(40, 40, 140, 198), homography: IDENTITY_H });
  const b = ticketQuad({ quad: rect(260, 40, 140, 198), homography: IDENTITY_H });

  function live() {
    let ctx = initialBatchContext();
    ctx = reduceBatch(ctx, { type: "REQUEST_PERMISSION" });
    ctx = reduceBatch(ctx, { type: "PERMISSION_GRANTED" });
    return reduceBatch(ctx, { type: "CAMERA_READY" });
  }

  it("automatically captures only after every ticket is stable", () => {
    let ctx = live();
    for (let i = 0; i < 7; i += 1) {
      ctx = reduceBatch(ctx, { type: "FRAME", analysis: batchFrame([a, b]), at: 1000 + i * 180 });
    }
    expect(ctx.state).toBe("CAPTURING");
  });

  it("resets stability when the paper count changes", () => {
    let ctx = live();
    for (let i = 0; i < 4; i += 1) {
      ctx = reduceBatch(ctx, { type: "FRAME", analysis: batchFrame([a, b]), at: 1000 + i * 180 });
    }
    const c = ticketQuad({ quad: rect(480, 40, 140, 198) });
    ctx = reduceBatch(ctx, { type: "FRAME", analysis: batchFrame([a, b, c]), at: 1800 });
    expect(ctx.holdMs).toBe(0);
    expect(ctx.state).toBe("HOLD_STEADY");
  });

  it("keeps a manual fallback while automatic capture is enabled", () => {
    let ctx = live();
    ctx = reduceBatch(ctx, { type: "FRAME", analysis: batchFrame([a, b]), at: 1000 });
    expect(ctx.state).toBe("HOLD_STEADY");
    ctx = reduceBatch(ctx, { type: "SHUTTER", at: 1100 });
    expect(ctx.state).toBe("CAPTURING");
  });

  it("creates one capture result per ticket", () => {
    let ctx = live();
    for (let i = 0; i < 7; i += 1) {
      ctx = reduceBatch(ctx, { type: "FRAME", analysis: batchFrame([a, b]), at: 1000 + i * 180 });
    }
    ctx = reduceBatch(ctx, { type: "FRAME_GRABBED", at: 2300 });
    ctx = reduceBatch(ctx, {
      type: "CAPTURE_SUCCEEDED",
      at: 2400,
      captures: [
        { id: "a", hash: "00", ticketId: "T-A", byteSize: 10 },
        { id: "b", hash: "ff", ticketId: "T-B", byteSize: 10 },
      ],
    });
    expect(ctx.capturedCount).toBe(2);
    expect(ctx.lastCaptures).toHaveLength(2);
  });
});
