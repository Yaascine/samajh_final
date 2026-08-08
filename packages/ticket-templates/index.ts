/**
 * Shared ticket-template types and loader.
 *
 * The JSON in this package is the single source of truth for three consumers:
 * the Python print renderer, the Python crop pipeline, and the browser scanner
 * that needs to know where the corner markers and QR code sit. Importing the
 * same file everywhere is what stops those three drifting apart.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type RegionType = "working" | "answer" | "choice" | "explanation";

export interface Choice {
  value: string;
  label_en: string;
  label_ur?: string;
}

export interface Region extends Rect {
  id: string;
  question_id: string;
  type: RegionType;
  label_en: string;
  label_ur?: string;
  prefix_en?: string;
  choices?: Choice[];
}

export interface Marker extends Rect {
  id: "tl" | "tr" | "bl" | "br";
}

export interface Label extends Rect {
  id: string;
  text_en: string;
  text_ur?: string;
  style: string;
}

export interface PageSpec {
  size: string;
  width_mm: number;
  height_mm: number;
  per_a4_sheet: number;
}

export interface TicketTemplate {
  template_id: string;
  schema_version: number;
  topic_id: string;
  title_en: string;
  title_ur?: string;
  page: PageSpec;
  normalized_width: number;
  normalized_height: number;
  border: Rect & { stroke: number };
  corner_markers: Marker[];
  qr: Rect;
  labels: Label[];
  seat_box?: Rect & { id: string; label_en: string; label_ur?: string };
  regions: Region[];
}

/** Payload encoded in a printed QR code. Deliberately carries no student data. */
export interface QRPayload {
  schema_version: number;
  template_id: string;
  ticket_id: string;
}

export const QR_SCHEMA_VERSION = 1;

import grade5FractionsUnlikeV1 from "./grade5-fractions-unlike-v1.json";

export const TEMPLATES: Record<string, TicketTemplate> = {
  "grade5-fractions-unlike-v1": grade5FractionsUnlikeV1 as TicketTemplate,
};

export const DEFAULT_TEMPLATE_ID = "grade5-fractions-unlike-v1";

export function getTemplate(templateId: string): TicketTemplate {
  const template = TEMPLATES[templateId];
  if (!template) throw new Error(`Unknown template: ${templateId}`);
  return template;
}

/** Aspect ratio (width / height) the scanner should expect from a ticket. */
export function aspectRatio(template: TicketTemplate): number {
  return template.normalized_width / template.normalized_height;
}

/**
 * Parse a scanned QR string. Returns null for anything that is not one of our
 * tickets — a scanner will happily read a product barcode or a wall poster,
 * and those must not be treated as student work.
 */
export function parseQRPayload(raw: string): QRPayload | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;

  const candidate = data as Partial<QRPayload>;
  if (
    typeof candidate.schema_version !== "number" ||
    typeof candidate.template_id !== "string" ||
    typeof candidate.ticket_id !== "string"
  ) {
    return null;
  }

  // A future ticket version we do not understand: route to manual handling
  // rather than guessing at its layout.
  if (candidate.schema_version !== QR_SCHEMA_VERSION) return null;

  return candidate as QRPayload;
}

/** Convert a normalized rect to pixel bounds within a corrected scan. */
export function toPixels(
  rect: Rect,
  template: TicketTemplate,
  imageWidth: number,
  imageHeight: number,
): { left: number; top: number; right: number; bottom: number } {
  const scaleX = imageWidth / template.normalized_width;
  const scaleY = imageHeight / template.normalized_height;
  return {
    left: Math.round(rect.x * scaleX),
    top: Math.round(rect.y * scaleY),
    right: Math.round((rect.x + rect.width) * scaleX),
    bottom: Math.round((rect.y + rect.height) * scaleY),
  };
}
