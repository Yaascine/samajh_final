/**
 * Duplicate suppression.
 *
 * The trap here is that every ticket in a class is *printed from the same
 * template*. A perceptual hash of the whole page would be near-identical for
 * forty different children's work, and the scanner would refuse every ticket
 * after the first. So the hash is taken over the printed QR box alone — the
 * one region guaranteed to differ between tickets, because it encodes the
 * ticket id — and the handwriting, which varies for reasons that have nothing
 * to do with identity, is deliberately left out of it.
 *
 * When the browser manages to decode the QR outright, that id wins: it is an
 * exact answer where the hash is a similarity score.
 */

import { applyHomography } from "./geometry";
import { bilinear } from "./gray";
import type { Rect } from "@samajh/ticket-templates";
import type { Gray, Homography } from "./types";
import type { ScannerThresholds } from "./thresholds";

const HASH_COLUMNS = 9;
const HASH_ROWS = 8;
/**
 * Sub-samples averaged into each hash cell.
 *
 * A QR code is the highest-frequency thing on the page, so point-sampling it
 * on a 9x8 grid measures aliasing rather than content: the same ticket shifted
 * five pixels produced hashes 21 bits apart, well past the duplicate
 * threshold. Averaging each cell over its whole footprint — which is what a
 * difference hash is supposed to do — measures module *density* instead, and
 * that is stable under small movements while still differing between codes.
 */
const CELL_SAMPLES = 5;

/**
 * 64-bit difference hash of a template rectangle, as 16 hex characters.
 *
 * Row-wise neighbour comparisons rather than absolute levels, so the hash
 * survives the exposure changing between one frame and the next.
 */
export function perceptualHash(
  gray: Gray,
  homography: Homography,
  rect: Rect,
): string {
  const cellWidth = rect.width / HASH_COLUMNS;
  const cellHeight = rect.height / HASH_ROWS;
  const samples: number[] = [];

  for (let j = 0; j < HASH_ROWS; j += 1) {
    for (let i = 0; i < HASH_COLUMNS; i += 1) {
      let total = 0;
      let count = 0;
      for (let sy = 0; sy < CELL_SAMPLES; sy += 1) {
        const v = rect.y + (j + (sy + 0.5) / CELL_SAMPLES) * cellHeight;
        for (let sx = 0; sx < CELL_SAMPLES; sx += 1) {
          const u = rect.x + (i + (sx + 0.5) / CELL_SAMPLES) * cellWidth;
          const p = applyHomography(homography, { x: u, y: v });
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          if (p.x < 0 || p.y < 0 || p.x >= gray.width || p.y >= gray.height) continue;
          total += bilinear(gray, p.x, p.y);
          count += 1;
        }
      }
      samples.push(count === 0 ? 0 : total / count);
    }
  }

  let hex = "";
  for (let j = 0; j < HASH_ROWS; j += 1) {
    let byte = 0;
    for (let i = 0; i < HASH_COLUMNS - 1; i += 1) {
      const left = samples[j * HASH_COLUMNS + i]!;
      const right = samples[j * HASH_COLUMNS + i + 1]!;
      byte = (byte << 1) | (left > right ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

const BIT_COUNTS = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  BIT_COUNTS[i] = (i & 1) + BIT_COUNTS[i >> 1]!;
}

/** Number of differing bits. Returns 64 for malformed or mismatched input. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length || a.length === 0) return 64;
  let distance = 0;
  for (let i = 0; i < a.length; i += 2) {
    const byteA = Number.parseInt(a.slice(i, i + 2), 16);
    const byteB = Number.parseInt(b.slice(i, i + 2), 16);
    if (Number.isNaN(byteA) || Number.isNaN(byteB)) return 64;
    distance += BIT_COUNTS[byteA ^ byteB]!;
  }
  return distance;
}

export interface CaptureFingerprint {
  hash: string;
  /** Decoded from the QR when the browser could read one, else null. */
  ticketId: string | null;
  at: number;
}

export interface DuplicateVerdict {
  duplicate: boolean;
  reason: "ticket-id" | "image-hash" | null;
  /** Closest Hamming distance seen, for the debug overlay. */
  distance: number | null;
}

export class DuplicateRegistry {
  private readonly entries: CaptureFingerprint[] = [];

  constructor(private readonly thresholds: ScannerThresholds) {}

  get size(): number {
    return this.entries.length;
  }

  /** Drop entries older than the suppression window. */
  prune(now: number): void {
    const cutoff = now - this.thresholds.duplicateWindowMs;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i]!.at < cutoff) this.entries.splice(i, 1);
    }
  }

  check(candidate: CaptureFingerprint): DuplicateVerdict {
    this.prune(candidate.at);

    if (candidate.ticketId) {
      const match = this.entries.some((entry) => entry.ticketId === candidate.ticketId);
      if (match) return { duplicate: true, reason: "ticket-id", distance: 0 };
    }

    let closest: number | null = null;
    for (const entry of this.entries) {
      const distance = hammingDistance(entry.hash, candidate.hash);
      if (closest === null || distance < closest) closest = distance;
    }

    if (closest !== null && closest <= this.thresholds.duplicateHammingMax) {
      return { duplicate: true, reason: "image-hash", distance: closest };
    }
    return { duplicate: false, reason: null, distance: closest };
  }

  remember(fingerprint: CaptureFingerprint): void {
    this.entries.push(fingerprint);
  }

  clear(): void {
    this.entries.length = 0;
  }
}
