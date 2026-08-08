import { describe, expect, it } from "vitest";

import { detectTickets } from "../src/detect";
import { DuplicateRegistry, hammingDistance, perceptualHash } from "../src/dedupe";
import { DEFAULT_THRESHOLDS, withThresholds } from "../src/thresholds";
import type { Quad } from "../src/types";
import { TEMPLATE, renderTicket } from "./render";

const T = DEFAULT_THRESHOLDS;

function uprightQuad(): Quad {
  return [
    { x: 70, y: 40 },
    { x: 410, y: 40 },
    { x: 410, y: 520 },
    { x: 70, y: 520 },
  ];
}

/** Hash a rendered ticket the way the capture path does. */
function hashOf(options: Parameters<typeof renderTicket>[0]): string {
  // Larger than the analysis frame: hashing happens on the captured
  // full-resolution image, where the code is actually resolvable.
  const gray = renderTicket({ width: 960, height: 1280, ...options });
  const [ticket] = detectTickets(gray, TEMPLATE, T).tickets;
  if (!ticket) throw new Error("ticket not detected while hashing");
  return perceptualHash(gray, ticket.homography, TEMPLATE.qr);
}

function scale(quad: Quad, factor: number): Quad {
  return quad.map((p) => ({ x: p.x * factor, y: p.y * factor })) as unknown as Quad;
}

describe("perceptual hash", () => {
  const base = scale(uprightQuad(), 2);

  it("produces a 64-bit hash", () => {
    const hash = hashOf({ quad: base, qrSeed: 1 });
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is stable for the same ticket seen from a slightly different position", () => {
    const a = hashOf({ quad: base, qrSeed: 4 });
    const moved = base.map((p) => ({ x: p.x + 7, y: p.y - 5 })) as unknown as Quad;
    const b = hashOf({ quad: moved, qrSeed: 4 });
    expect(hammingDistance(a, b)).toBeLessThanOrEqual(T.duplicateHammingMax);
  });

  it("survives the exposure changing between frames", () => {
    const a = hashOf({ quad: base, qrSeed: 4 });
    const b = hashOf({ quad: base, qrSeed: 4, exposure: -45 });
    expect(hammingDistance(a, b)).toBeLessThanOrEqual(T.duplicateHammingMax);
  });

  it("separates two different tickets printed from the same template", () => {
    // The whole point: every ticket in a class carries identical printed
    // layout and differs only in its code. Hashing the page rather than the
    // code would make every ticket a duplicate of the first one scanned.
    const a = hashOf({ quad: base, qrSeed: 1 });
    const b = hashOf({ quad: base, qrSeed: 2 });
    expect(hammingDistance(a, b)).toBeGreaterThan(T.duplicateHammingMax);
  });

  it("treats malformed or mismatched hashes as maximally distant", () => {
    expect(hammingDistance("", "")).toBe(64);
    expect(hammingDistance("ff", "ffff")).toBe(64);
    expect(hammingDistance("zzzz", "0000")).toBe(64);
    expect(hammingDistance("ffffffffffffffff", "0000000000000000")).toBe(64);
    expect(hammingDistance("ffffffffffffffff", "ffffffffffffffff")).toBe(0);
  });
});

describe("duplicate registry", () => {
  const fingerprint = (over: Partial<{ hash: string; ticketId: string | null; at: number }> = {}) => ({
    hash: "0f1e2d3c4b5a6978",
    ticketId: null as string | null,
    at: 1000,
    ...over,
  });

  it("accepts the first capture it ever sees", () => {
    const registry = new DuplicateRegistry(T);
    expect(registry.check(fingerprint()).duplicate).toBe(false);
  });

  it("rejects the same image a second time", () => {
    const registry = new DuplicateRegistry(T);
    registry.remember(fingerprint());
    const verdict = registry.check(fingerprint({ at: 2000 }));
    expect(verdict.duplicate).toBe(true);
    expect(verdict.reason).toBe("image-hash");
  });

  it("prefers a decoded ticket id over image similarity", () => {
    const registry = new DuplicateRegistry(T);
    registry.remember(fingerprint({ ticketId: "T-4KQ7BM" }));
    // A different photograph of the same ticket: nothing like the same hash,
    // but the code says outright that it has already been scanned.
    const verdict = registry.check(
      fingerprint({ hash: "ffffffffffffffff", ticketId: "T-4KQ7BM", at: 5000 }),
    );
    expect(verdict.duplicate).toBe(true);
    expect(verdict.reason).toBe("ticket-id");
  });

  it("lets a different ticket through", () => {
    const registry = new DuplicateRegistry(T);
    registry.remember(fingerprint({ ticketId: "T-4KQ7BM" }));
    const verdict = registry.check(
      fingerprint({ hash: "ffffffffffffffff", ticketId: "T-9XR2WD", at: 5000 }),
    );
    expect(verdict.duplicate).toBe(false);
  });

  it("forgets captures once the suppression window has passed", () => {
    const thresholds = withThresholds({ duplicateWindowMs: 1000 });
    const registry = new DuplicateRegistry(thresholds);
    registry.remember(fingerprint({ at: 1000 }));

    expect(registry.check(fingerprint({ at: 1500 })).duplicate).toBe(true);
    expect(registry.check(fingerprint({ at: 2600 })).duplicate).toBe(false);
    expect(registry.size).toBe(0);
  });

  it("reports the closest distance even when nothing matched", () => {
    const registry = new DuplicateRegistry(T);
    registry.remember(fingerprint({ hash: "ffffffffffffffff" }));
    const verdict = registry.check(fingerprint({ hash: "0000000000000000", at: 2000 }));
    expect(verdict.duplicate).toBe(false);
    expect(verdict.distance).toBe(64);
  });

  it("suppresses a whole run of the same ticket, not just the next frame", () => {
    const registry = new DuplicateRegistry(T);
    registry.remember(fingerprint({ at: 1000 }));
    for (let i = 1; i <= 10; i += 1) {
      expect(registry.check(fingerprint({ at: 1000 + i * 500 })).duplicate).toBe(true);
    }
  });
});
