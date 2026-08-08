import { describe, expect, it } from "vitest";
import type { Rect } from "@samajh/ticket-templates";

import { detectTickets, templateMarkerAspect, templateMarkerCentres } from "../src/detect";
import { applyHomography, distance, maxCornerMotion } from "../src/geometry";
import { createGray } from "../src/gray";
import { sweepMarkerCandidates, verifyCornerMarkers } from "../src/markers";
import { DEFAULT_THRESHOLDS } from "../src/thresholds";
import type { MarkerCandidate, Quad } from "../src/types";
import {
  INTERIOR_CLUTTER,
  TEMPLATE,
  expectedMarkerQuad,
  renderTicket,
  renderTwoTickets,
} from "./render";

const T = DEFAULT_THRESHOLDS;

/** An upright ticket filling most of a portrait frame. */
function uprightQuad(): Quad {
  return [
    { x: 70, y: 40 },
    { x: 410, y: 40 },
    { x: 410, y: 520 },
    { x: 70, y: 520 },
  ];
}

function rotate180(quad: Quad): Quad {
  return [quad[2], quad[3], quad[0], quad[1]];
}

/** Largest distance between corresponding corners, in pixels. */
function cornerError(a: Quad, b: Quad): number {
  let worst = 0;
  for (let i = 0; i < 4; i += 1) worst = Math.max(worst, distance(a[i]!, b[i]!));
  return worst;
}

describe("template geometry", () => {
  it("derives the marker rectangle from the shared template definition", () => {
    const centres = templateMarkerCentres(TEMPLATE);
    expect(centres).toEqual([
      { x: 77, y: 77 },
      { x: 923, y: 77 },
      { x: 923, y: 1337 },
      { x: 77, y: 1337 },
    ]);
    expect(templateMarkerAspect(TEMPLATE)).toBeCloseTo(846 / 1260, 6);
  });
});

describe("single ticket detection", () => {
  it("finds exactly one ticket in a clean frontal frame", () => {
    const quad = uprightQuad();
    const gray = renderTicket({ quad });
    const result = detectTickets(gray, TEMPLATE, T);

    // Four corners plus the QR box's three isolated finder rings: the marker
    // filters are deliberately loose here, so the *interior* squares reach the
    // quad search too. It is the grouping, not the pre-filter, that must tell
    // corners from finders — see "interior clutter" below.
    expect(result.markerCount).toBe(7);
    expect(result.tickets).toHaveLength(1);
  });

  it("recovers the printed marker corners it was given", () => {
    const quad = uprightQuad();
    const gray = renderTicket({ quad });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;

    // Ground truth is the marker centres pushed through the same homography
    // the renderer used, so this asserts the whole chain: threshold, labelling,
    // centroid, corner ordering.
    expect(cornerError(ticket!.quad, expectedMarkerQuad(quad))).toBeLessThan(2.5);
  });

  it("labels corners in template order, not in frame order", () => {
    const quad = uprightQuad();
    const [ticket] = detectTickets(renderTicket({ quad }), TEMPLATE, T).tickets;
    const [tl, tr, br, bl] = ticket!.quad;
    expect(tl.x).toBeLessThan(tr.x);
    expect(tl.y).toBeLessThan(bl.y);
    expect(br.x).toBeGreaterThan(bl.x);
    expect(br.y).toBeGreaterThan(tr.y);
  });

  it("returns nothing for a frame with no ticket in it", () => {
    const gray = createGray(480, 640, 130);
    for (let i = 0; i < gray.data.length; i += 1) {
      gray.data[i] = 130 + ((i * 37) % 11);
    }
    const result = detectTickets(gray, TEMPLATE, T);
    expect(result.tickets).toHaveLength(0);
  });

  it("finds no ticket when a marker is covered, and says how many it saw", () => {
    const gray = renderTicket({
      quad: uprightQuad(),
      // A thumb over the bottom-left marker.
      occlude: [{ x: 10, y: 1270, width: 140, height: 130 }],
    });
    const result = detectTickets(gray, TEMPLATE, T);
    // Three corners survive, plus the three finder rings the loose pre-filter
    // admits — but with no fourth corner there is no quad, so no ticket.
    expect(result.markerCount).toBe(6);
    expect(result.tickets).toHaveLength(0);
  });

  it("reports two tickets when two are in frame", () => {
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
    const result = detectTickets(renderTwoTickets(left, right), TEMPLATE, T);
    expect(result.tickets).toHaveLength(2);
  });

  it("does not report the same ticket twice", () => {
    const result = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T);
    expect(result.tickets).toHaveLength(1);
  });
});

describe("interior clutter", () => {
  /** The page's own interior printed squares, modelled like the real print. */
  function clutteredQuad(): Quad {
    return uprightQuad();
  }

  it("confirms exactly four corner markers on a page full of printed boxes", () => {
    const result = detectTickets(
      renderTicket({ quad: clutteredQuad(), interiorSquares: INTERIOR_CLUTTER }),
      TEMPLATE,
      T,
    );

    // Ten squares survive the loose pre-filter — four corners, three QR finder
    // rings, three badges (two checkboxes fuse with the choice row) — but only
    // the four corner blobs are the size the template's markers must be.
    expect(result.markerCount).toBeGreaterThan(4);
    expect(result.cornerCount).toBe(4);
    expect(result.tickets).toHaveLength(1);
  });

  it("refuses every quad that substitutes an interior box for a corner", () => {
    const result = detectTickets(
      renderTicket({ quad: clutteredQuad(), interiorSquares: INTERIOR_CLUTTER }),
      TEMPLATE,
      T,
    );

    // The same-shaped quads a single ticket can spawn from four corners plus
    // six interior boxes: each one fails on at least one corner's size, and a
    // failed corner is reported so the debug overlay can say *which* one.
    expect(result.rejectedQuads.length).toBeGreaterThan(0);
    for (const rejected of result.rejectedQuads) {
      expect(rejected.reason).toBe("marker-size");
      expect(rejected.areaMatches.some((m) => m < T.markerAreaMatchMin)).toBe(true);
    }
  });

  it("keeps the printed code legible once the ghost quads are gone", () => {
    const gray = renderTicket({ quad: clutteredQuad(), interiorSquares: INTERIOR_CLUTTER });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    expect(ticket).toBeDefined();
    expect(ticket!.qrContrast).toBeGreaterThan(T.minQrContrast);
  });
});

describe("corner-marker verification", () => {
  function cornerRects(): Rect[] {
    return (["tl", "tr", "br", "bl"] as const).map((id) => {
      const marker = TEMPLATE.corner_markers.find((m) => m.id === id)!;
      return { x: marker.x, y: marker.y, width: marker.width, height: marker.height };
    });
  }

  /** A marker-shaped blob centred on (cx, cy) with a (2*half+1)² bbox. */
  function markerAt(cx: number, cy: number, half: number): MarkerCandidate {
    return {
      area: (2 * half + 1) * (2 * half + 1),
      minX: cx - half,
      minY: cy - half,
      maxX: cx + half,
      maxY: cy + half,
      centroid: { x: cx, y: cy },
      touchesBorder: false,
      aspect: 1,
      fill: 1,
      score: 1,
    };
  }

  it("accepts a quad whose blobs are the size the template's corners should be", () => {
    // The upright quad maps the template's 74-unit marker rectangles to about
    // 30x28 px (the quad is 340x480 against the marker-quad's 846x1260), so a
    // 29x29 blob is the real printed-corner geometry, within a pixel.
    const quad: Quad = uprightQuad();
    const markers = quad.map((p) => markerAt(p.x, p.y, 14));
    const result = verifyCornerMarkers(quad, markers, cornerRects(), T.markerAreaMatchMin);
    expect(result.passed).toBe(true);
    for (const ratio of result.areaMatches) expect(ratio).toBeGreaterThan(0.8);
  });

  it("rejects a corner replaced by an interior box, naming the corner", () => {
    const quad: Quad = uprightQuad();
    const markers = quad.map((p) => markerAt(p.x, p.y, 14));
    // A QR finder ring is printed at ~43 units against the corners' 74, so at
    // the same scale it is a much smaller blob — 15 px instead of ~30.
    markers[1] = markerAt(quad[1]!.x, quad[1]!.y, 7);
    const result = verifyCornerMarkers(quad, markers, cornerRects(), T.markerAreaMatchMin);
    expect(result.passed).toBe(false);
    expect(result.failedCorner).toBe(1); // tr
    expect(result.areaMatches[1]).toBeLessThan(T.markerAreaMatchMin);
  });

  it("rejects a corner replaced by a box larger than a marker", () => {
    const quad: Quad = uprightQuad();
    const markers = quad.map((p) => markerAt(p.x, p.y, 14));
    // The seat box is 154x82 template units — a 62x33 px rectangle here,
    // roughly three times the area a corner marker should occupy.
    const br = quad[2]!;
    markers[2] = {
      ...markerAt(br.x, br.y, 14),
      area: 62 * 33,
      minX: br.x - 31,
      maxX: br.x + 31,
      minY: br.y - 16,
      maxY: br.y + 16,
    };
    const result = verifyCornerMarkers(quad, markers, cornerRects(), T.markerAreaMatchMin);
    expect(result.passed).toBe(false);
    expect(result.failedCorner).toBe(2); // br
  });
});

describe("rejection tracing", () => {
  const cluttered = () =>
    renderTicket({ quad: uprightQuad(), interiorSquares: INTERIOR_CLUTTER });

  it("costs nothing when it is not asked for", () => {
    const result = detectTickets(cluttered(), TEMPLATE, T);
    expect(result.trace).toBeNull();
    // The counts that are cheap enough to always carry are still there.
    expect(result.preCapCandidateCount).toBeGreaterThanOrEqual(result.candidates.length);
  });

  it("records one entry per quad that reached corner verification", () => {
    const { trace, tickets } = detectTickets(cluttered(), TEMPLATE, T, { trace: true });
    expect(trace).not.toBeNull();
    expect(tickets).toHaveLength(1);

    const verified = trace!.quads.filter((q) =>
      ["marker-size", "overlap", "orientation", "accepted"].includes(q.rule),
    );
    expect(verified.length).toBeGreaterThan(1);
    // Exactly one survivor: the whole point of the corner-marker check.
    expect(verified.filter((q) => q.rule === "accepted")).toHaveLength(1);
  });

  it("gives every rejected quad a measured value and the bound it failed", () => {
    const { trace } = detectTickets(cluttered(), TEMPLATE, T, { trace: true });
    for (const quad of trace!.quads) {
      expect(Number.isFinite(quad.measured)).toBe(true);
      expect(quad.expected).not.toBe("");
      expect(quad.corners).toHaveLength(4);
      expect(quad.markerIds).toHaveLength(4);
      // Marker ids must resolve to real candidates, or the overlay's red
      // outlines would point at blobs that were never considered.
      for (const id of quad.markerIds) expect(id).toBeGreaterThanOrEqual(0);
    }
  });

  it("names the corner whose blob was the wrong size", () => {
    const { trace } = detectTickets(cluttered(), TEMPLATE, T, { trace: true });
    const sized = trace!.quads.filter((q) => q.rule === "marker-size");
    expect(sized.length).toBeGreaterThan(0);
    for (const quad of sized) {
      expect(quad.failedCorner).toBeGreaterThanOrEqual(0);
      expect(quad.areaMatches[quad.failedCorner]!).toBeLessThan(T.markerAreaMatchMin);
      expect(quad.measured).toBe(quad.areaMatches[quad.failedCorner]);
    }
  });

  it("explains a refused blob, not just the survivors", () => {
    const { trace } = detectTickets(cluttered(), TEMPLATE, T, { trace: true });
    expect(trace!.blobRejects.length).toBeGreaterThan(0);
    for (const reject of trace!.blobRejects) {
      expect(reject.expected).not.toBe("");
      expect(Number.isFinite(reject.measured)).toBe(true);
    }
  });

  it("separates a blob that is too big from one that is too small", () => {
    // Both fail `markerAreaFraction`, and folding them into one bucket would
    // hide the case that matters: a corner marker fused with the printed page
    // border becomes one perimeter-spanning blob and is refused as too-large,
    // which is a different story from a speck of printed text.
    const frame = { width: 480, height: 640 };
    const blob = (minX: number, minY: number, size: number) => ({
      area: size * size,
      minX,
      minY,
      maxX: minX + size - 1,
      maxY: minY + size - 1,
      centroid: { x: minX + size / 2, y: minY + size / 2 },
      touchesBorder: false,
    });

    const { rejects } = sweepMarkerCandidates(
      [blob(10, 10, 4), blob(100, 100, 200)],
      frame.width,
      frame.height,
      T,
      true,
    );

    expect(rejects.map((r) => r.rule)).toEqual(["too-small", "too-large"]);
    expect(rejects[0]!.expected).toContain(`${T.markerAreaFractionMin}`);
    expect(rejects[1]!.expected).toContain(`${T.markerAreaFractionMax}`);
  });

  it("accepts the real ticket with all four corner sizes matching", () => {
    const { trace } = detectTickets(cluttered(), TEMPLATE, T, { trace: true });
    const accepted = trace!.quads.find((q) => q.rule === "accepted")!;
    expect(accepted.areaMatches).toHaveLength(4);
    for (const match of accepted.areaMatches) expect(match).toBeGreaterThan(0.8);
  });
});

describe("corner markers merging into the page border", () => {
  /**
   * The template leaves 16 normalized units between the page border's inner
   * edge and each corner marker — about 2.4 mm on A5, and only 5-7 px once a
   * held page is downscaled to a 480-wide analysis frame. If ink spread or a
   * low Otsu threshold closes that gap, the four markers stop being four
   * components and become part of one perimeter-spanning blob, and detection
   * has nothing left to group.
   *
   * These two tests are the instrument's own calibration: the probe has to
   * read near zero on a page whose markers are separate and near one on a page
   * whose markers are fused, or its verdict on a real photograph means nothing.
   */
  const border = (result: ReturnType<typeof detectTickets>) =>
    result.trace!.components.find((c) => c.areaFraction > 0.2 && c.fill < 0.35)!;

  it("reads no corner ownership when the markers are separate", () => {
    const result = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T, {
      trace: true,
    });

    // The page border is its own component and spans the page, but it owns
    // none of the marker windows — the border line runs well outside them.
    expect(border(result).cornersOwned).toBe(0);
    expect(result.trace!.components.some((c) => c.looksFused)).toBe(false);

    // And the markers are present as four separate accepted components.
    const markers = result.trace!.components.filter((c) => c.verdict === "accepted");
    expect(markers.length).toBeGreaterThanOrEqual(4);
    expect(result.tickets).toHaveLength(1);
  });

  it("reads full corner ownership when the border swallows the markers", () => {
    // 24 units of stroke puts the border's inner edge at 42, past the markers'
    // outer edge at 40, so the two are one connected component by construction.
    const result = detectTickets(
      renderTicket({ quad: uprightQuad(), borderStroke: 24 }),
      TEMPLATE,
      T,
      { trace: true },
    );

    const fused = result.trace!.components.filter((c) => c.looksFused);
    expect(fused).toHaveLength(1);
    expect(fused[0]!.cornersOwned).toBe(4);

    // The fused component is a thin outline plus four squares, so it is mostly
    // empty bounding box — and it is far too big to be a marker.
    expect(fused[0]!.fill).toBeLessThan(0.4);
    expect(fused[0]!.areaFraction).toBeGreaterThan(T.markerAreaFractionMax);
    expect(fused[0]!.verdict).toBe("too-large");

    // With no separate markers left there is no ticket at all.
    expect(result.tickets).toHaveLength(0);
    expect(result.cornerCount).toBe(0);
  });

  it("does not mistake the solid desk behind the page for a fused border", () => {
    // The desk is one frame-spanning dark component and trivially owns its own
    // bbox corners, so `cornersOwned` alone would flag it. Fill is what tells a
    // solid background from a thin printed outline.
    const result = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T, {
      trace: true,
    });
    const desk = result.trace!.components.find((c) => c.touchesFrameBorder)!;
    expect(desk.cornersOwned).toBe(4);
    expect(desk.fill).toBeGreaterThan(0.35);
    expect(desk.looksFused).toBe(false);
  });

  it("labels components exactly, so ownership is not confused with proximity", () => {
    const result = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T, {
      trace: true,
    });
    // Every component's own pixel count must equal its label's population;
    // otherwise `cornerSolidity` is measuring the wrong component.
    for (const component of result.trace!.components) {
      expect(component.area).toBeGreaterThan(0);
      expect(component.fill).toBeLessThanOrEqual(1);
      expect(component.cornerSolidity).toHaveLength(4);
    }
    const ids = result.trace!.components.map((c) => c.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("photographing a screen rather than paper", () => {
  /** An upright ticket of a given page width, centred in a 480x640 frame. */
  function pageQuad(pageWidth: number): Quad {
    const pageHeight =
      (pageWidth * TEMPLATE.normalized_height) / TEMPLATE.normalized_width;
    const x = (480 - pageWidth) / 2;
    const y = (640 - pageHeight) / 2;
    return [
      { x, y },
      { x: x + pageWidth, y },
      { x: x + pageWidth, y: y + pageHeight },
      { x, y: y + pageHeight },
    ];
  }

  /**
   * The beat pattern an LCD's pixel grid makes against a camera sensor.
   *
   * This is the one degradation that modulates the *interior* of a solid block
   * rather than its edges, which is why it is the only thing that can drop a
   * filled square's fill ratio while leaving its bounding box the right size.
   */
  function moire(gray: ReturnType<typeof renderTicket>, amplitude: number) {
    for (let y = 0; y < gray.height; y += 1) {
      for (let x = 0; x < gray.width; x += 1) {
        const i = y * gray.width + x;
        gray.data[i] =
          gray.data[i]! +
          amplitude * Math.sin((x * Math.PI) / 1.7) * Math.sin((y * Math.PI) / 2.3);
      }
    }
    return gray;
  }

  const SMALL = 140; // page 140 px wide -> corner markers about 10 px

  it("reads a small ticket on paper, so size alone is not the limit", () => {
    const quad = pageQuad(SMALL);
    const result = detectTickets(
      renderTicket({ width: 480, height: 640, quad, blurRadius: 1, noise: 3 }),
      TEMPLATE,
      T,
      { trace: true },
    );

    // 10 px markers are small but solid, and detection is comfortable.
    const truth = expectedMarkerQuad(quad);
    const corners = result.trace!.components.filter((c) =>
      truth.some((t) => distance(t, c.centroid) < 8),
    );
    expect(corners).toHaveLength(4);
    for (const corner of corners) expect(corner.fill).toBeGreaterThan(0.85);
    expect(result.tickets).toHaveLength(1);
  });

  it("loses the markers when display moire breaks up their interiors", () => {
    const quad = pageQuad(SMALL);
    const frame = moire(
      renderTicket({
        width: 480,
        height: 640,
        quad,
        blurRadius: 1,
        noise: 3,
        // A backlit panel: paper and surround both bright, ink lifted off black.
        desk: 205,
        paper: 205,
        ink: 100,
      }),
      50,
    );
    // Bezel above and desk below. A photograph of a laptop always carries them,
    // and they are what the global Otsu threshold ends up balancing against.
    for (let y = 0; y < 640; y += 1) {
      if (y >= 110 && y < 520) continue;
      for (let x = 0; x < 480; x += 1) frame.data[y * 480 + x] = y < 110 ? 25 : 30;
    }
    const result = detectTickets(frame, TEMPLATE, T, { trace: true });

    const truth = expectedMarkerQuad(quad);
    const corners = result.trace!.components.filter((c) =>
      truth.some((t) => distance(t, c.centroid) < 8),
    );

    // The markers are still *there* — found, at the right places, the right
    // size. They are hollowed out, and `fill` is what refuses them.
    expect(corners.length).toBeGreaterThanOrEqual(3);
    expect(corners.filter((c) => c.fill < T.markerFillMin).length).toBeGreaterThan(0);
    expect(corners.some((c) => c.verdict === "fill")).toBe(true);

    // Which leaves too few corners to build a ticket from.
    expect(result.tickets).toHaveLength(0);
  });
});

describe("the candidate cap", () => {
  /** A ticket seen from above at a normal hand-held tilt. */
  const TILTED: Quad = [
    { x: 130, y: 60 },
    { x: 350, y: 60 },
    { x: 420, y: 560 },
    { x: 60, y: 560 },
  ];

  function cornerRanks(quad: Quad): number[] {
    const gray = renderTicket({ quad, interiorSquares: INTERIOR_CLUTTER });
    const { candidates } = detectTickets(gray, TEMPLATE, T);
    const truth = expectedMarkerQuad(quad);
    return truth.map((corner) =>
      candidates.findIndex((c) => distance(c.centroid, corner) < 10),
    );
  }

  /**
   * The regression this suite exists for.
   *
   * The cap is a silent truncation, so whatever the candidate ranking puts
   * last is what gets discarded on a cluttered page. Ranking by squareness is
   * inverted under perspective — foreshortening makes a real 74x74 corner
   * marker *less* square (31x40, aspect 0.78) while a small interior box
   * quantises to exactly 1.00 — so the four blobs being searched for sorted to
   * the bottom and were evicted first.
   *
   * That was survivable while any ticket-shaped quad was accepted: a ghost quad
   * built from interior boxes still produced a detection. Once
   * `verifyCornerMarkers` required the true four, the same eviction turned a
   * detected ticket into no ticket at all.
   */
  it("ranks the printed corners above interior clutter, tilted or not", () => {
    for (const quad of [uprightQuad(), TILTED]) {
      const ranks = cornerRanks(quad);
      expect(ranks).not.toContain(-1);
      // The four corners are the four largest squares on the page, so they
      // take the first four slots and no cap can reach them.
      expect([...ranks].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
    }
  });

  it("still finds a tilted ticket with the cap squeezed to exactly four", () => {
    const gray = renderTicket({ quad: TILTED, interiorSquares: INTERIOR_CLUTTER });
    const squeezed = { ...T, maxMarkerCandidates: 4 };
    const result = detectTickets(gray, TEMPLATE, squeezed, { trace: true });

    expect(result.preCapCandidateCount).toBeGreaterThan(squeezed.maxMarkerCandidates);
    expect(result.tickets).toHaveLength(1);
    expect(result.cornerCount).toBe(4);
  });

  it("reports over-subscription so a truncated list is never silent", () => {
    const gray = renderTicket({ quad: TILTED, interiorSquares: INTERIOR_CLUTTER });
    const result = detectTickets(gray, TEMPLATE, { ...T, maxMarkerCandidates: 5 });
    expect(result.preCapCandidateCount).toBeGreaterThan(result.candidates.length);
  });
});

describe("perspective estimation", () => {
  it("solves a homography that maps template points onto the frame", () => {
    const quad = uprightQuad();
    const [ticket] = detectTickets(renderTicket({ quad }), TEMPLATE, T).tickets;
    const truth = expectedMarkerQuad(quad);
    const centres = templateMarkerCentres(TEMPLATE);

    for (let i = 0; i < 4; i += 1) {
      const mapped = applyHomography(ticket!.homography, centres[i]!);
      expect(distance(mapped, truth[i]!)).toBeLessThan(2.5);
    }
  });

  it("maps the QR box onto the printed QR box", () => {
    const quad = uprightQuad();
    const [ticket] = detectTickets(renderTicket({ quad }), TEMPLATE, T).tickets;
    const centre = applyHomography(ticket!.homography, {
      x: TEMPLATE.qr.x + TEMPLATE.qr.width / 2,
      y: TEMPLATE.qr.y + TEMPLATE.qr.height / 2,
    });
    // The QR sits in the upper right of the page, so it must land in the upper
    // right of the detected quad.
    expect(centre.x).toBeGreaterThan((quad[0].x + quad[1].x) / 2);
    expect(centre.y).toBeLessThan((quad[0].y + quad[3].y) / 2);
  });

  it("reports near-perfect metrics for a flat, square-on ticket", () => {
    const [ticket] = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T).tickets;
    const m = ticket!.perspective;
    expect(m.maxCornerDeviationDeg).toBeLessThan(2);
    expect(m.horizontalSymmetry).toBeGreaterThan(0.98);
    expect(m.verticalSymmetry).toBeGreaterThan(0.98);
    expect(m.aspect).toBeCloseTo(templateMarkerAspect(TEMPLATE), 1);
  });

  it("detects a ticket viewed at an angle and reports the skew", () => {
    // Top edge narrower than the bottom: the camera is looking down the page.
    const tilted: Quad = [
      { x: 130, y: 60 },
      { x: 350, y: 60 },
      { x: 420, y: 560 },
      { x: 60, y: 560 },
    ];
    const [ticket] = detectTickets(renderTicket({ quad: tilted }), TEMPLATE, T).tickets;
    expect(ticket).toBeDefined();
    expect(ticket!.perspective.horizontalSymmetry).toBeLessThan(0.75);
    expect(ticket!.perspective.maxCornerDeviationDeg).toBeGreaterThan(5);
  });

  it("rejects a quad whose proportions are not the ticket's", () => {
    // Four markers arranged in a near-square, nothing like a 0.67 ratio page.
    const square: Quad = [
      { x: 100, y: 100 },
      { x: 400, y: 100 },
      { x: 400, y: 400 },
      { x: 100, y: 400 },
    ];
    const gray = createGray(480, 640, 240);
    for (const corner of square) {
      for (let dy = -9; dy <= 9; dy += 1) {
        for (let dx = -9; dx <= 9; dx += 1) {
          const x = Math.round(corner.x + dx);
          const y = Math.round(corner.y + dy);
          gray.data[y * 480 + x] = 12;
        }
      }
    }
    const result = detectTickets(gray, TEMPLATE, T);
    expect(result.markerCount).toBe(4);
    expect(result.tickets).toHaveLength(0);
  });
});

describe("orientation", () => {
  it("labels an upside-down ticket by its printed corners, not the frame's", () => {
    const quad = uprightQuad();
    const upright = detectTickets(renderTicket({ quad }), TEMPLATE, T).tickets[0]!;
    const flipped = detectTickets(
      renderTicket({ quad: rotate180(quad) }),
      TEMPLATE,
      T,
    ).tickets[0]!;

    // Same four physical points either way; what changes is which is called
    // top-left. A ticket rotated 180 degrees has its printed tl at the frame's
    // bottom-right.
    expect(flipped.quad[0].x).toBeGreaterThan(flipped.quad[2].x);
    expect(flipped.quad[0].y).toBeGreaterThan(flipped.quad[2].y);
    expect(maxCornerMotion(upright.quad, flipped.quad)).toBeGreaterThan(0.5);
    expect(flipped.orientationConfidence).toBeGreaterThan(T.minOrientationConfidence);
  });

  it("is confident about orientation when the QR box is visible", () => {
    const [ticket] = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T).tickets;
    expect(ticket!.orientationConfidence).toBeGreaterThan(0.5);
    expect(ticket!.qrContrast).toBeGreaterThan(T.minQrContrast);
  });

  it("reports a covered code as unreadable rather than as a confident reading", () => {
    // A thumb over the QR box is dark. Scored on darkness alone this looks
    // like the *best* possible QR; scored on structure it is flat, which is
    // what it actually is.
    const gray = renderTicket({ quad: uprightQuad(), occlude: [TEMPLATE.qr] });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    expect(ticket).toBeDefined();
    expect(ticket!.qrContrast).toBeLessThan(T.minQrContrast);
  });

  it("reports a ticket with no printed code as unreadable", () => {
    const gray = renderTicket({ quad: uprightQuad(), withoutQr: true });
    const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
    expect(ticket).toBeDefined();
    expect(ticket!.qrContrast).toBeLessThan(T.minQrContrast);
  });
});

describe("distance", () => {
  it("still finds a ticket held too far away, so the advice can be specific", () => {
    const small: Quad = [
      { x: 130, y: 170 },
      { x: 338, y: 170 },
      { x: 338, y: 464 },
      { x: 130, y: 464 },
    ];
    const result = detectTickets(renderTicket({ quad: small }), TEMPLATE, T);
    expect(result.tickets).toHaveLength(1);
    expect(result.tickets[0]!.frameFraction).toBeLessThan(T.minFrameFraction);
  });

  it("reports a comfortably framed ticket as above the closeness floor", () => {
    const [ticket] = detectTickets(renderTicket({ quad: uprightQuad() }), TEMPLATE, T).tickets;
    expect(ticket!.frameFraction).toBeGreaterThan(T.minFrameFraction);
  });
});
