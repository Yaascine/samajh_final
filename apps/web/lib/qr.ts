"use client";

import { parseQRPayload } from "@samajh/ticket-templates";

/**
 * Best-effort QR decoding in the browser.
 *
 * `BarcodeDetector` exists in Chrome and Android WebView but not in Safari, so
 * this is explicitly a *bonus* signal: when it works, duplicate suppression
 * gets an exact ticket id instead of an image similarity score. When it does
 * not, nothing breaks — the backend decodes the same code from the uploaded
 * image, at full resolution, where it has a far better chance anyway.
 */

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorConstructor = new (options: {
  formats: string[];
}) => BarcodeDetectorLike;

let detector: BarcodeDetectorLike | null = null;
let attempted = false;

export function qrDecodingAvailable(): boolean {
  return typeof window !== "undefined" && "BarcodeDetector" in window;
}

function getDetector(): BarcodeDetectorLike | null {
  if (attempted) return detector;
  attempted = true;
  if (!qrDecodingAvailable()) return null;
  try {
    const Ctor = (window as unknown as { BarcodeDetector: BarcodeDetectorConstructor })
      .BarcodeDetector;
    detector = new Ctor({ formats: ["qr_code"] });
  } catch {
    detector = null;
  }
  return detector;
}

/** Ticket id from a Samajh QR in the frame, or null. */
export async function decodeTicketId(
  source: CanvasImageSource,
): Promise<string | null> {
  const active = getDetector();
  if (!active) return null;

  try {
    const codes = await active.detect(source);
    for (const code of codes) {
      // A scanner will happily read a product barcode or a poster on the wall.
      // Only our own payload shape counts.
      const payload = parseQRPayload(code.rawValue);
      if (payload) return payload.ticket_id;
    }
  } catch {
    return null;
  }
  return null;
}
