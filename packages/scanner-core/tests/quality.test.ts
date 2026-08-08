import { describe, expect, it } from "vitest";

import { analyzeFrame } from "../src/analyze";
import { measureBlur } from "../src/blur";
import { measureBrightness } from "../src/brightness";
import { detectTickets } from "../src/detect";
import { createGray } from "../src/gray";
import { guidanceFor, primaryRejection } from "../src/feedback";
import { DEFAULT_THRESHOLDS } from "../src/thresholds";
import type { Quad, RejectionCode } from "../src/types";
import { TEMPLATE, INTERIOR_CLUTTER, renderTicket, renderTickets } from "./render";

const T = DEFAULT_THRESHOLDS;

function uprightQuad(): Quad {
  return [
    { x: 70, y: 40 },
    { x: 410, y: 40 },
    { x: 410, y: 520 },
    { x: 70, y: 520 },
  ];
}

function analyse(gray: ReturnType<typeof renderTicket>) {
  return analyzeFrame(gray, TEMPLATE, T);
}

describe("blur", () => {
  it("scores a sharp ticket well above the threshold", () => {
    const gray = renderTicket({ quad: uprightQuad() });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    const blur = measureBlur(gray, ticket!.quad);
    expect(blur.samples).toBeGreaterThan(1000);
    expect(blur.variance).toBeGreaterThan(T.minLaplacianVariance);
  });

  it("falls as the same ticket is defocused", () => {
    const quad = uprightQuad();
    const sharp = renderTicket({ quad, noise: 0 });
    const soft = renderTicket({ quad, blurRadius: 2, noise: 0 });
    const [a] = detectTickets(sharp, TEMPLATE, T).tickets;
    const [b] = detectTickets(soft, TEMPLATE, T).tickets;
    expect(measureBlur(soft, b!.quad).variance).toBeLessThan(
      measureBlur(sharp, a!.quad).variance,
    );
  });

  it("measures the ticket, not the desk around it", () => {
    // A busy desk with a smeared ticket on it must still read as blurred.
    const gray = renderTicket({ quad: uprightQuad(), blurRadius: 3, noise: 0 });
    for (let y = 0; y < gray.height; y += 1) {
      for (let x = 0; x < gray.width; x += 1) {
        const inTicket = x > 60 && x < 420 && y > 30 && y < 530;
        if (!inTicket) gray.data[y * gray.width + x] = (x * 13 + y * 7) % 2 ? 20 : 235;
      }
    }
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    expect(ticket).toBeDefined();
    expect(measureBlur(gray, ticket!.quad).variance).toBeLessThan(T.minLaplacianVariance);
  });

  it("reports zero rather than dividing by nothing on an empty region", () => {
    const gray = createGray(64, 64, 200);
    const degenerate: Quad = [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
    ];
    const blur = measureBlur(gray, degenerate);
    expect(Number.isFinite(blur.variance)).toBe(true);
    expect(blur.variance).toBe(0);
  });
});

describe("brightness", () => {
  it("reports a well-lit ticket inside the accepted band", () => {
    const gray = renderTicket({ quad: uprightQuad() });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    const b = measureBrightness(gray, ticket!.quad, T.clipLevel);
    expect(b.meanLuma).toBeGreaterThan(T.minMeanLuma);
    expect(b.meanLuma).toBeLessThan(T.maxMeanLuma);
    expect(b.clippedFraction).toBeLessThan(T.maxClippedFraction);
  });

  it("ignores a dark desk when judging the paper's exposure", () => {
    const gray = renderTicket({ quad: uprightQuad(), desk: 8 });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    const b = measureBrightness(gray, ticket!.quad, T.clipLevel);
    expect(b.meanLuma).toBeGreaterThan(T.minMeanLuma);
  });

  it("separates a dim room from a reflection on the paper", () => {
    const quad = uprightQuad();
    const dim = renderTicket({ quad, exposure: -190 });
    const glared = renderTicket({ quad, glare: { cx: 0.5, cy: 0.4, rx: 0.16, ry: 0.13 } });

    const dimTicket = detectTickets(dim, TEMPLATE, T).tickets[0];
    const glaredTicket = detectTickets(glared, TEMPLATE, T).tickets[0];
    expect(dimTicket).toBeDefined();
    expect(glaredTicket).toBeDefined();

    const dimMetrics = measureBrightness(dim, dimTicket!.quad, T.clipLevel);
    const glaredMetrics = measureBrightness(glared, glaredTicket!.quad, T.clipLevel);

    expect(dimMetrics.meanLuma).toBeLessThan(T.minMeanLuma);
    expect(dimMetrics.clippedFraction).toBeLessThan(T.maxClippedFraction);

    expect(glaredMetrics.meanLuma).toBeGreaterThan(T.minMeanLuma);
    expect(glaredMetrics.clippedFraction).toBeGreaterThan(T.maxClippedFraction);
  });
});

describe("frame analysis", () => {
  it("accepts a clean, close, sharp, well-lit ticket", () => {
    const result = analyse(renderTicket({ quad: uprightQuad() }));
    expect(result.rejections).toEqual([]);
    expect(result.acceptable).toBe(true);
    expect(result.ticket).not.toBeNull();
  });

  const rejects: Array<[string, () => ReturnType<typeof renderTicket>, RejectionCode]> = [
    [
      "an empty desk",
      () => createGray(480, 640, 128),
      "NO_TICKET",
    ],
    [
      "a ticket with one corner covered",
      () =>
        renderTicket({
          quad: uprightQuad(),
          occlude: [{ x: 10, y: 1270, width: 140, height: 130 }],
        }),
      "PARTIAL_TICKET",
    ],
    [
      "a ticket too far away",
      () =>
        renderTicket({
          quad: [
            { x: 130, y: 170 },
            { x: 338, y: 170 },
            { x: 338, y: 464 },
            { x: 130, y: 464 },
          ],
        }),
      "TOO_FAR",
    ],
    [
      "a ticket viewed from a steep angle",
      () =>
        renderTicket({
          quad: [
            { x: 150, y: 70 },
            { x: 330, y: 70 },
            { x: 445, y: 570 },
            { x: 35, y: 570 },
          ],
        }),
      "TOO_SKEWED",
    ],
    [
      "a ticket whose code is covered",
      () => renderTicket({ quad: uprightQuad(), occlude: [TEMPLATE.qr] }),
      "QR_OBSCURED",
    ],
    [
      "a dim room",
      () => renderTicket({ quad: uprightQuad(), exposure: -190 }),
      "TOO_DARK",
    ],
    [
      "a blown-out frame",
      () => renderTicket({ quad: uprightQuad(), exposure: 90 }),
      "TOO_BRIGHT",
    ],
    [
      "a reflection on the paper",
      () => renderTicket({ quad: uprightQuad(), glare: { cx: 0.5, cy: 0.4, rx: 0.16, ry: 0.13 } }),
      "GLARE",
    ],
    [
      "a defocused ticket",
      () => renderTicket({ quad: uprightQuad(), blurRadius: 3, noise: 0 }),
      "BLURRY",
    ],
  ];

  it.each(rejects)("refuses to capture %s", (_name, build, expected) => {
    const result = analyse(build());
    expect(result.acceptable).toBe(false);
    expect(result.rejections).toContain(expected);
  });

  it("reports two tickets as one ticket too many", () => {
    const left: Quad = [
      { x: 30, y: 40 },
      { x: 260, y: 40 },
      { x: 260, y: 440 },
      { x: 30, y: 440 },
    ];
    const right: Quad = [
      { x: 350, y: 40 },
      { x: 580, y: 40 },
      { x: 580, y: 440 },
      { x: 350, y: 440 },
    ];
    const result = analyzeFrame(renderTickets([left, right]), TEMPLATE, T);
    expect(result.rejections).toContain("MULTIPLE_TICKETS");
    expect(result.acceptable).toBe(false);
  });

  it("reads one page covered in printed boxes as a single, legible ticket", () => {
    // The regression this phase is fixing: the printed interior boxes — number
    // badges, QR finder rings, checkboxes — passed the marker pre-filters and
    // grouped into ghost quads, so one physical ticket read as two and its code
    // as covered. Only the four true corners survive the size verification now.
    const result = analyse(
      renderTicket({ quad: uprightQuad(), interiorSquares: INTERIOR_CLUTTER }),
    );
    expect(result.tickets).toHaveLength(1);
    expect(result.rejections).not.toContain("MULTIPLE_TICKETS");
    expect(result.rejections).not.toContain("QR_OBSCURED");
    expect(result.acceptable).toBe(true);
  });

  it("gives one actionable Urdu instruction, not a list of complaints", () => {
    // A dim frame fails on exposure *and* on code legibility at once.
    const result = analyse(renderTicket({ quad: uprightQuad(), exposure: -190 }));
    expect(result.rejections.length).toBeGreaterThan(1);
    expect(result.rejections).toContain("QR_OBSCURED");

    // Lighting is the cause; the unreadable code is a symptom of it in a dim
    // room. The teacher is told to fix the light.
    expect(primaryRejection(result.rejections)).toBe("TOO_DARK");
    const guidance = guidanceFor(result.rejections);
    expect(guidance.ur).toBe("روشنی بڑھائیں۔");
  });

  it("finishes a frame well inside the analysis interval", () => {
    const gray = renderTicket({ quad: uprightQuad() });
    // Warm the JIT so the number reflects the steady state, not first-call cost.
    for (let i = 0; i < 3; i += 1) analyzeFrame(gray, TEMPLATE, T);
    const result = analyzeFrame(gray, TEMPLATE, T);
    expect(result.elapsedMs).toBeLessThan(T.analysisIntervalMs);
  });
});
