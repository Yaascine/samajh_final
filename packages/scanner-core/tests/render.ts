/**
 * Synthetic ticket renderer for tests.
 *
 * Draws a ticket from the *real* template definition — the same
 * `grade5-fractions-unlike-v1.json` the print renderer uses — into a grayscale
 * frame, through an arbitrary homography. That lets a test place a ticket at a
 * known position, at a known tilt, and then assert that detection recovers the
 * corners it was given, rather than asserting that some hand-written fixture
 * happens to parse.
 *
 * Rendering is inverse-mapped (frame pixel -> template point) so a tilted
 * ticket has no sampling gaps.
 */

import { getTemplate, type Rect, type TicketTemplate } from "@samajh/ticket-templates";

import { homographyFromPoints, applyHomography } from "../src/geometry";
import { createGray } from "../src/gray";
import type { Gray, Point, Quad } from "../src/types";

export const TEMPLATE: TicketTemplate = getTemplate("grade5-fractions-unlike-v1");

/**
 * Interior printed boxes that pass the loose marker pre-filters and get
 * mistaken for corner markers: three question-number badges down the left
 * column and two filled choice checkboxes. The QR box's three finder rings are
 * drawn by the QR renderer itself, isolated by their white separator bands.
 */
export const INTERIOR_CLUTTER: Rect[] = [
  { x: 60, y: 356, width: 40, height: 40 },
  { x: 60, y: 686, width: 40, height: 40 },
  { x: 60, y: 1010, width: 40, height: 40 },
  { x: 75, y: 1100, width: 40, height: 40 },
  { x: 220, y: 1100, width: 40, height: 40 },
];

export const PAPER = 238;
export const DESK = 120;
export const INK = 18;
const INK_DEFAULT = 18;
export const RULE = 128;

export interface RenderOptions {
  width?: number;
  height?: number;
  /** Where the ticket's page corners land, in frame pixels (tl,tr,br,bl). */
  quad: Quad;
  /** Base luma of everything outside the ticket. */
  desk?: number;
  /**
   * Luma of printed ink. Toner on paper is near black (the 18 default); a
   * ticket shown on a backlit LCD is not — its "black" is lifted by the
   * backlight, which compresses the contrast the threshold has to work with.
   */
  ink?: number;
  /** Paper luma; lower it to simulate a dim room. */
  paper?: number;
  /** Gaussian-ish blur radius in pixels, applied after drawing. */
  blurRadius?: number;
  /** Added to every pixel after drawing, for exposure tests. */
  exposure?: number;
  /** Elliptical blown-out highlight, as a fraction of the frame. */
  glare?: { cx: number; cy: number; rx: number; ry: number };
  /** Template-space rectangles to paint over, e.g. a thumb on the QR box. */
  occlude?: Rect[];
  /** Deterministic noise amplitude. */
  noise?: number;
  /** Distinct code pattern per ticket, so two tickets are not identical. */
  qrSeed?: number;
  /** Skip the QR block — used to prove orientation resolution depends on it. */
  withoutQr?: boolean;
  /**
   * Override the printed page border's stroke width, in template units.
   *
   * The template leaves 16 units between the border's inner edge (24) and the
   * corner markers (40). Widening the stroke past that closes the gap, which
   * is exactly what ink spread, a dim frame or a low Otsu threshold does on a
   * real photograph — the markers stop being four separate components and
   * become part of one perimeter-spanning blob.
   */
  borderStroke?: number;
  /**
   * Solid ink squares painted at template positions, beyond the template's own
   * markers and QR. Models the real printed page's interior boxes — question
   * number badges, QR finder patterns, filled checkboxes — which pass the
   * current blob pre-filters and get mistaken for corner markers.
   */
  interiorSquares?: Rect[];
}

/** Page corners in normalized template space. */
export function pageCorners(template: TicketTemplate = TEMPLATE): Point[] {
  return [
    { x: 0, y: 0 },
    { x: template.normalized_width, y: 0 },
    { x: template.normalized_width, y: template.normalized_height },
    { x: 0, y: template.normalized_height },
  ];
}

/** Marker centres mapped through a quad — the ground truth for detection. */
export function expectedMarkerQuad(quad: Quad, template: TicketTemplate = TEMPLATE): Quad {
  const h = homographyFromPoints(pageCorners(template), quad);
  if (!h) throw new Error("degenerate quad");
  const centres = (["tl", "tr", "br", "bl"] as const).map((id) => {
    const m = template.corner_markers.find((marker) => marker.id === id)!;
    return applyHomography(h, { x: m.x + m.width / 2, y: m.y + m.height / 2 });
  });
  return [centres[0]!, centres[1]!, centres[2]!, centres[3]!];
}

function inside(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function onOutline(rect: Rect, x: number, y: number, stroke: number): boolean {
  if (!inside(rect, x, y)) return false;
  return (
    x - rect.x < stroke ||
    rect.x + rect.width - x < stroke ||
    y - rect.y < stroke ||
    rect.y + rect.height - y < stroke
  );
}

/** Ink value at a point in normalized template space. */
function ticketValueAt(
  template: TicketTemplate,
  u: number,
  v: number,
  options: RenderOptions,
): number {
  const paper = options.paper ?? PAPER;
  const INK = options.ink ?? INK_DEFAULT;

  for (const rect of options.occlude ?? []) {
    // A hand or a shadow over part of the page: mid-dark and featureless.
    if (inside(rect, u, v)) return 96;
  }

  for (const marker of template.corner_markers) {
    if (inside(marker, u, v)) return INK;
  }

  for (const rect of options.interiorSquares ?? []) {
    if (inside(rect, u, v)) return INK;
  }

  if (!options.withoutQr && inside(template.qr, u, v)) {
    // A 21-module code with a quiet zone and three isolated finder rings — the
    // same structure the print renderer's qrcode library produces. The finder
    // rings must stay separated from the data modules by white, because on a
    // real page they are: connected by ink they would not be blobs at all, and
    // the whole point of the interior-clutter fixtures is that they *are*.
    const module = template.qr.width / 25;
    const mx = Math.floor((u - template.qr.x) / module);
    const my = Math.floor((v - template.qr.y) / module);
    if (mx < 2 || my < 2 || mx > 22 || my > 22) return paper;

    const inFinder = (cx: number, cy: number) =>
      mx >= cx - 3 && mx <= cx + 3 && my >= cy - 3 && my <= cy + 3;
    const finderAt = (cx: number, cy: number) => {
      if (!inFinder(cx, cy)) return false;
      const r = my - (cy - 3);
      const c = mx - (cx - 3);
      const ring = r === 0 || r === 6 || c === 0 || c === 6;
      const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      return ring || core;
    };
    const separated = (cx: number, cy: number) =>
      Math.max(Math.abs(mx - cx), Math.abs(my - cy)) === 4;

    const topLeft = finderAt(5, 5);
    const topRight = finderAt(17, 5);
    const bottomLeft = finderAt(5, 17);
    if (topLeft || topRight || bottomLeft) return INK;
    // The white separator band that keeps a finder from fusing with the data.
    if (separated(5, 5) || separated(17, 5) || separated(5, 17)) return paper;

    // Remaining data modules, hashed rather than `(… + seed * 13) % 3`, which
    // collapses every third seed onto the same pattern and would have let a
    // "two different tickets" test pass by comparing a ticket with itself.
    const seed = options.qrSeed ?? 1;
    const r = Math.abs(noiseAt(mx * 31 + seed * 977, my * 17 + seed * 613));
    return r > 0.5 ? INK : paper;
  }

  if (onOutline(template.border, u, v, options.borderStroke ?? template.border.stroke)) {
    return 40;
  }

  for (const region of template.regions) {
    if (onOutline(region, u, v, 3)) return RULE;
  }

  if (template.seat_box && onOutline(template.seat_box, u, v, 3)) return RULE;

  // Printed label text, approximated as a broken horizontal rule so the frame
  // carries realistic small dark clutter for the blob filters to reject.
  for (const label of template.labels) {
    const baseline = label.y + label.height * 0.62;
    if (v >= baseline && v < baseline + 5 && u > label.x && u < label.x + label.width * 0.8) {
      if (Math.floor(u / 17) % 3 !== 0) return 70;
    }
  }

  return paper;
}

function blur(gray: Gray, radius: number): Gray {
  if (radius <= 0) return gray;
  const out = createGray(gray.width, gray.height, 0);
  const r = Math.round(radius);
  for (let y = 0; y < gray.height; y += 1) {
    for (let x = 0; x < gray.width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -r; dy <= r; dy += 1) {
        const sy = y + dy;
        if (sy < 0 || sy >= gray.height) continue;
        for (let dx = -r; dx <= r; dx += 1) {
          const sx = x + dx;
          if (sx < 0 || sx >= gray.width) continue;
          sum += gray.data[sy * gray.width + sx]!;
          count += 1;
        }
      }
      out.data[y * gray.width + x] = sum / count;
    }
  }
  return out;
}

/** Deterministic value noise — tests must not depend on Math.random. */
function noiseAt(x: number, y: number): number {
  const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return (n - Math.floor(n)) * 2 - 1;
}

/**
 * Paint one ticket into an existing frame, touching only the pixels its page
 * actually covers. Compositing whole frames instead — taking the darker of two
 * renders — silently buries the second ticket under the first render's desk.
 */
function drawTicket(
  gray: Gray,
  quad: Quad,
  options: RenderOptions,
  template: TicketTemplate,
): void {
  const toTemplate = homographyFromPoints(quad, pageCorners(template));
  if (!toTemplate) throw new Error("degenerate quad");

  for (let y = 0; y < gray.height; y += 1) {
    for (let x = 0; x < gray.width; x += 1) {
      const p = applyHomography(toTemplate, { x: x + 0.5, y: y + 0.5 });
      if (
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        p.x >= 0 &&
        p.y >= 0 &&
        p.x < template.normalized_width &&
        p.y < template.normalized_height
      ) {
        gray.data[y * gray.width + x] = ticketValueAt(template, p.x, p.y, options);
      }
    }
  }
}

/** Noise, blur and exposure applied once to the finished frame. */
function postProcess(input: Gray, options: RenderOptions): Gray {
  const noise = options.noise ?? 2;
  const noisy = createGray(input.width, input.height, 0);
  for (let y = 0; y < input.height; y += 1) {
    for (let x = 0; x < input.width; x += 1) {
      const i = y * input.width + x;
      noisy.data[i] = input.data[i]! + noiseAt(x, y) * noise;
    }
  }

  let result = blur(noisy, options.blurRadius ?? 0);

  const exposure = options.exposure ?? 0;
  const glare = options.glare;
  if (exposure !== 0 || glare) {
    const out = createGray(result.width, result.height, 0);
    for (let y = 0; y < result.height; y += 1) {
      for (let x = 0; x < result.width; x += 1) {
        let value = result.data[y * result.width + x]! + exposure;
        if (glare) {
          const dx = (x - glare.cx * result.width) / (glare.rx * result.width);
          const dy = (y - glare.cy * result.height) / (glare.ry * result.height);
          const d = dx * dx + dy * dy;
          if (d < 1) value = 255;
        }
        out.data[y * result.width + x] = value;
      }
    }
    result = out;
  }

  return result;
}

export function renderTicket(
  options: RenderOptions,
  template: TicketTemplate = TEMPLATE,
): Gray {
  const gray = createGray(
    options.width ?? 480,
    options.height ?? 640,
    options.desk ?? DESK,
  );
  drawTicket(gray, options.quad, options, template);
  return postProcess(gray, options);
}

/** Render several tickets into one frame — a desk with more than one paper. */
export function renderTickets(
  quads: Quad[],
  options: Omit<RenderOptions, "quad"> = {},
  template: TicketTemplate = TEMPLATE,
): Gray {
  const gray = createGray(options.width ?? 640, options.height ?? 480, options.desk ?? DESK);
  for (const quad of quads) drawTicket(gray, quad, { ...options, quad }, template);
  return postProcess(gray, { ...options, quad: quads[0]! });
}

export function renderTwoTickets(a: Quad, b: Quad, width = 640, height = 480): Gray {
  return renderTickets([a, b], { width, height });
}
