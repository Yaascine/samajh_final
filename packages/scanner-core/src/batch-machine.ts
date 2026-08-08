/** Pure state machine for a stable set of two-to-five tickets. */

import type { CameraFailure } from "./permissions";
import type { BatchAnalysis } from "./batch";
import { maxCornerMotion } from "./geometry";
import type { CaptureSummary, ScannerState } from "./machine";
import { DEFAULT_THRESHOLDS, type ScannerThresholds } from "./thresholds";
import type { Quad, RejectionCode } from "./types";

export interface BatchScannerContext {
  state: ScannerState;
  holdMs: number;
  holdProgress: number;
  lastFrameAt: number | null;
  lastQuads: Quad[];
  lastMotion: number | null;
  rejections: RejectionCode[];
  emptyFrames: number;
  cooldownUntil: number;
  capturedCount: number;
  duplicateCount: number;
  failure: CameraFailure | null;
  lastError: string | null;
  lastCaptures: CaptureSummary[];
}

export type BatchScannerEvent =
  | { type: "REQUEST_PERMISSION" }
  | { type: "PERMISSION_GRANTED" }
  | { type: "PERMISSION_FAILED"; failure: CameraFailure }
  | { type: "CAMERA_READY" }
  | { type: "CAMERA_FAILED"; failure: CameraFailure }
  | { type: "FRAME"; analysis: BatchAnalysis; at: number }
  | { type: "SHUTTER"; at: number }
  | { type: "FRAME_GRABBED"; at: number }
  | { type: "CAPTURE_SUCCEEDED"; captures: CaptureSummary[]; at: number }
  | { type: "CAPTURE_DUPLICATE"; at: number }
  | { type: "CAPTURE_FAILED"; error: string; at: number }
  | { type: "CONFIRMATION_ELAPSED" }
  | { type: "RESET" };

export function initialBatchContext(): BatchScannerContext {
  return {
    state: "IDLE", holdMs: 0, holdProgress: 0, lastFrameAt: null,
    lastQuads: [], lastMotion: null, rejections: [], emptyFrames: 0,
    cooldownUntil: 0, capturedCount: 0, duplicateCount: 0, failure: null,
    lastError: null, lastCaptures: [],
  };
}

const LIVE: ScannerState[] = ["SEARCHING", "PAPERS_DETECTED", "CHECKING_QUALITY", "HOLD_STEADY"];

function clear(ctx: BatchScannerContext): BatchScannerContext {
  return { ...ctx, holdMs: 0, holdProgress: 0, lastQuads: [], lastMotion: null };
}

function batchMotion(previous: Quad[], next: Quad[]): number | null {
  if (previous.length !== next.length || next.length === 0) return null;
  return Math.max(...next.map((quad, index) => maxCornerMotion(previous[index]!, quad)));
}

export function reduceBatch(
  context: BatchScannerContext,
  event: BatchScannerEvent,
  thresholds: ScannerThresholds = DEFAULT_THRESHOLDS,
): BatchScannerContext {
  switch (event.type) {
    case "REQUEST_PERMISSION": return { ...initialBatchContext(), state: "REQUESTING_PERMISSION" };
    case "PERMISSION_GRANTED": return { ...context, state: "INITIALIZING_CAMERA", failure: null };
    case "PERMISSION_FAILED": return { ...context, state: "PERMISSION_DENIED", failure: event.failure };
    case "CAMERA_READY": return { ...clear(context), state: "SEARCHING", failure: null };
    case "CAMERA_FAILED": return { ...context, state: "CAMERA_ERROR", failure: event.failure };
    case "FRAME": {
      if (context.state === "WAITING_FOR_REMOVAL") {
        if (event.analysis.tickets.length > 0) return { ...context, lastFrameAt: event.at, emptyFrames: 0 };
        const emptyFrames = context.emptyFrames + 1;
        if (emptyFrames < thresholds.removalFramesRequired) return { ...context, lastFrameAt: event.at, emptyFrames };
        return { ...clear(context), state: "COOLDOWN", emptyFrames: 0, cooldownUntil: event.at + thresholds.cooldownMs };
      }
      if (context.state === "COOLDOWN") {
        return event.at >= context.cooldownUntil
          ? { ...clear(context), state: "SEARCHING", lastFrameAt: event.at }
          : { ...context, lastFrameAt: event.at };
      }
      if (!LIVE.includes(context.state)) return context;
      const base = { ...context, lastFrameAt: event.at, rejections: event.analysis.rejections };
      if (!event.analysis.acceptable) {
        const quality = event.analysis.rejections.some((code) => ["BLURRY", "TOO_DARK", "TOO_BRIGHT", "GLARE"].includes(code));
        return { ...clear(base), state: event.analysis.tickets.length === 0 ? "SEARCHING" : quality ? "CHECKING_QUALITY" : "PAPERS_DETECTED" };
      }
      const quads = event.analysis.tickets.map((ticket) => ticket.quad);
      const motion = batchMotion(context.lastQuads, quads);
      const dt = context.lastFrameAt === null ? 0 : Math.max(0, Math.min(event.at - context.lastFrameAt, thresholds.analysisIntervalMs * 4));
      const still = motion !== null && motion <= thresholds.stabilityMotionFraction;
      const holdMs = still ? context.holdMs + dt : 0;
      if (holdMs >= thresholds.holdSteadyMs) {
        return { ...base, state: "CAPTURING", holdMs, holdProgress: 1, lastQuads: quads, lastMotion: motion, rejections: [] };
      }
      return { ...base, state: "HOLD_STEADY", holdMs, holdProgress: Math.min(1, holdMs / thresholds.holdSteadyMs), lastQuads: quads, lastMotion: motion, rejections: holdMs > 0 ? [] : ["NOT_STEADY"] };
    }
    case "SHUTTER": return context.state === "HOLD_STEADY" ? { ...context, state: "CAPTURING", holdProgress: 1, rejections: [] } : context;
    case "FRAME_GRABBED": return context.state === "CAPTURING" ? { ...context, state: "PROCESSING_CAPTURE" } : context;
    case "CAPTURE_SUCCEEDED": return { ...clear(context), state: "CAPTURED", capturedCount: context.capturedCount + event.captures.length, lastCaptures: event.captures, lastError: null, rejections: [] };
    case "CAPTURE_DUPLICATE": return { ...clear(context), state: "WAITING_FOR_REMOVAL", duplicateCount: context.duplicateCount + 1, rejections: ["DUPLICATE"], emptyFrames: 0 };
    case "CAPTURE_FAILED": return { ...clear(context), state: "SEARCHING", lastError: event.error, rejections: [], emptyFrames: 0 };
    case "CONFIRMATION_ELAPSED": return context.state === "CAPTURED" ? { ...context, state: "WAITING_FOR_REMOVAL", emptyFrames: 0 } : context;
    case "RESET": return initialBatchContext();
    default: { const exhaustive: never = event; return exhaustive; }
  }
}
