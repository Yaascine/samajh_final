/**
 * The scanner state machine.
 *
 * An explicit reducer rather than a web of React effects, for one reason: the
 * decision to take a photograph without being asked has to be auditable. Every
 * transition here is a pure function of (context, event, thresholds), so the
 * whole capture path — including the stability timer, the removal gate and the
 * cooldown — is testable by feeding synthetic frames with synthetic clocks.
 *
 * The state names are the ones documented in docs/ARCHITECTURE.md, plus the
 * two error states that flow needs in practice.
 */

import type { CameraFailure } from "./permissions";
import type { FrameAnalysis, Quad, RejectionCode } from "./types";
import { maxCornerMotion } from "./geometry";
import { DEFAULT_THRESHOLDS, type ScannerThresholds } from "./thresholds";

export type ScannerState =
  | "IDLE"
  | "REQUESTING_PERMISSION"
  | "PERMISSION_DENIED"
  | "INITIALIZING_CAMERA"
  | "CAMERA_ERROR"
  | "SEARCHING"
  | "PAPERS_DETECTED"
  | "CHECKING_QUALITY"
  | "HOLD_STEADY"
  | "CAPTURING"
  | "PROCESSING_CAPTURE"
  | "CAPTURED"
  | "WAITING_FOR_REMOVAL"
  | "COOLDOWN";

/** Rejections that mean "the ticket is not framed properly". */
export const FRAMING_CODES: readonly RejectionCode[] = [
  "NO_TICKET",
  "PARTIAL_TICKET",
  "MULTIPLE_TICKETS",
  "TOO_FAR",
  "TOO_SKEWED",
  "QR_OBSCURED",
];

/** Rejections that mean "the ticket is framed, but the picture is no good". */
export const QUALITY_CODES: readonly RejectionCode[] = [
  "BLURRY",
  "TOO_DARK",
  "TOO_BRIGHT",
  "GLARE",
];

export interface CaptureSummary {
  /** Local queue id of the stored capture. */
  id: string;
  /** Perceptual hash used for duplicate suppression. */
  hash: string;
  /** Ticket id decoded from the QR, when the browser could read one. */
  ticketId: string | null;
  byteSize: number;
}

export interface ScannerContext {
  state: ScannerState;
  /** Continuous still time accumulated toward an automatic capture, ms. */
  holdMs: number;
  /** 0..1, drives the hold-steady ring. */
  holdProgress: number;
  /** Timestamp of the last processed frame, for dt accumulation. */
  lastFrameAt: number | null;
  /** Last accepted ticket quad, for motion comparison. */
  lastQuad: Quad | null;
  /** Corner motion measured on the last frame, as a fraction of the diagonal. */
  lastMotion: number | null;
  /** What to tell the teacher right now. */
  rejections: RejectionCode[];
  /** Consecutive ticket-free frames seen while waiting for removal. */
  emptyFrames: number;
  /** Wall-clock instant at which COOLDOWN ends. */
  cooldownUntil: number;
  capturedCount: number;
  duplicateCount: number;
  failure: CameraFailure | null;
  lastError: string | null;
  lastCapture: CaptureSummary | null;
}

export type ScannerEvent =
  | { type: "REQUEST_PERMISSION" }
  | { type: "PERMISSION_GRANTED" }
  | { type: "PERMISSION_FAILED"; failure: CameraFailure }
  | { type: "CAMERA_READY" }
  | { type: "CAMERA_FAILED"; failure: CameraFailure }
  | { type: "FRAME"; analysis: FrameAnalysis; at: number }
  /** Accessibility fallback: a teacher pressed the manual shutter. */
  | { type: "SHUTTER"; at: number }
  /** Host has pulled the full-resolution frame; encoding starts now. */
  | { type: "FRAME_GRABBED"; at: number }
  | { type: "CAPTURE_SUCCEEDED"; capture: CaptureSummary; at: number }
  | { type: "CAPTURE_DUPLICATE"; at: number }
  | { type: "CAPTURE_FAILED"; error: string; at: number }
  /** CAPTURED is a confirmation flash; the host advances it. */
  | { type: "CONFIRMATION_ELAPSED" }
  | { type: "RESET" };

export function initialContext(): ScannerContext {
  return {
    state: "IDLE",
    holdMs: 0,
    holdProgress: 0,
    lastFrameAt: null,
    lastQuad: null,
    lastMotion: null,
    rejections: [],
    emptyFrames: 0,
    cooldownUntil: 0,
    capturedCount: 0,
    duplicateCount: 0,
    failure: null,
    lastError: null,
    lastCapture: null,
  };
}

/** States in which an incoming frame should drive the capture decision. */
const LIVE_STATES: readonly ScannerState[] = [
  "SEARCHING",
  "PAPERS_DETECTED",
  "CHECKING_QUALITY",
  "HOLD_STEADY",
];

function firstOf(
  codes: readonly RejectionCode[],
  group: readonly RejectionCode[],
): boolean {
  return codes.some((code) => group.includes(code));
}

/** Reset everything that describes "a ticket is currently being lined up". */
function clearHold(context: ScannerContext): ScannerContext {
  return { ...context, holdMs: 0, holdProgress: 0, lastQuad: null, lastMotion: null };
}

/**
 * Frame-to-frame elapsed time, clamped.
 *
 * Without the clamp a stalled camera or a backgrounded tab hands the machine a
 * single frame with dt = 4000 ms, which satisfies the 800 ms hold in one step
 * and fires an automatic capture of an image nobody held steady. The clamp
 * means a stall costs the teacher one analysis interval, not a bad photograph.
 */
function frameDelta(
  context: ScannerContext,
  at: number,
  thresholds: ScannerThresholds,
): number {
  if (context.lastFrameAt === null) return 0;
  const dt = at - context.lastFrameAt;
  if (dt <= 0) return 0;
  return Math.min(dt, thresholds.analysisIntervalMs * 4);
}

function onFrame(
  context: ScannerContext,
  analysis: FrameAnalysis,
  at: number,
  thresholds: ScannerThresholds,
): ScannerContext {
  const base = { ...context, lastFrameAt: at, rejections: analysis.rejections };

  // Framing is wrong, or there is nothing there at all.
  if (analysis.ticket === null || firstOf(analysis.rejections, FRAMING_CODES)) {
    const state: ScannerState = analysis.tickets.length === 0 ? "SEARCHING" : "PAPERS_DETECTED";
    return { ...clearHold(base), state };
  }

  // Framed, but the picture would not be worth reading.
  if (firstOf(analysis.rejections, QUALITY_CODES)) {
    return { ...clearHold(base), state: "CHECKING_QUALITY", lastQuad: analysis.ticket.quad };
  }

  // Framed and sharp: accumulate stillness.
  const dt = frameDelta(context, at, thresholds);
  const motion =
    context.lastQuad !== null
      ? maxCornerMotion(context.lastQuad, analysis.ticket.quad)
      : null;
  const still = motion !== null && motion <= thresholds.stabilityMotionFraction;

  const holdMs = still ? context.holdMs + dt : 0;
  const holdProgress = Math.min(1, holdMs / thresholds.holdSteadyMs);

  if (holdMs >= thresholds.holdSteadyMs) {
    return {
      ...base,
      state: "CAPTURING",
      holdMs,
      holdProgress: 1,
      lastQuad: analysis.ticket.quad,
      lastMotion: motion,
      rejections: [],
    };
  }

  return {
    ...base,
    state: "HOLD_STEADY",
    holdMs,
    holdProgress,
    lastQuad: analysis.ticket.quad,
    lastMotion: motion,
    rejections: holdMs > 0 ? [] : ["NOT_STEADY"],
  };
}

function onFrameWhileWaiting(
  context: ScannerContext,
  analysis: FrameAnalysis,
  at: number,
  thresholds: ScannerThresholds,
): ScannerContext {
  const base = { ...context, lastFrameAt: at };

  // A ticket still in view resets the count. Requiring several consecutive
  // empty frames rather than one stops a hand briefly covering the marker from
  // reading as "the teacher swapped the paper".
  if (analysis.tickets.length > 0) {
    return { ...base, emptyFrames: 0 };
  }

  const emptyFrames = context.emptyFrames + 1;
  if (emptyFrames < thresholds.removalFramesRequired) {
    return { ...base, emptyFrames };
  }

  return {
    ...clearHold(base),
    state: "COOLDOWN",
    emptyFrames: 0,
    rejections: [],
    cooldownUntil: at + thresholds.cooldownMs,
  };
}

export function reduce(
  context: ScannerContext,
  event: ScannerEvent,
  thresholds: ScannerThresholds = DEFAULT_THRESHOLDS,
): ScannerContext {
  switch (event.type) {
    case "REQUEST_PERMISSION":
      return { ...initialContext(), state: "REQUESTING_PERMISSION" };

    case "PERMISSION_GRANTED":
      return { ...context, state: "INITIALIZING_CAMERA", failure: null };

    case "PERMISSION_FAILED":
      return { ...context, state: "PERMISSION_DENIED", failure: event.failure };

    case "CAMERA_READY":
      return { ...clearHold(context), state: "SEARCHING", failure: null, lastFrameAt: null };

    case "CAMERA_FAILED":
      return { ...context, state: "CAMERA_ERROR", failure: event.failure };

    case "FRAME": {
      if (LIVE_STATES.includes(context.state)) {
        return onFrame(context, event.analysis, event.at, thresholds);
      }
      if (context.state === "WAITING_FOR_REMOVAL") {
        return onFrameWhileWaiting(context, event.analysis, event.at, thresholds);
      }
      if (context.state === "COOLDOWN") {
        if (event.at >= context.cooldownUntil) {
          return { ...clearHold(context), state: "SEARCHING", lastFrameAt: event.at };
        }
        return { ...context, lastFrameAt: event.at };
      }
      // CAPTURING / PROCESSING_CAPTURE / CAPTURED / error states: frames keep
      // arriving from the camera loop but must not influence anything.
      return context;
    }

    case "SHUTTER": {
      // The manual fallback skips the hold timer but not the gates. A teacher
      // pressing a button is not evidence that the paper is framed and in
      // focus, so the shutter is live only once every other gate has passed.
      if (context.state !== "HOLD_STEADY") return context;
      return { ...context, state: "CAPTURING", holdProgress: 1, rejections: [] };
    }

    case "FRAME_GRABBED":
      if (context.state !== "CAPTURING") return context;
      return { ...context, state: "PROCESSING_CAPTURE" };

    case "CAPTURE_SUCCEEDED":
      return {
        ...clearHold(context),
        state: "CAPTURED",
        capturedCount: context.capturedCount + 1,
        lastCapture: event.capture,
        lastError: null,
        rejections: [],
        emptyFrames: 0,
      };

    case "CAPTURE_DUPLICATE":
      // A duplicate still has to leave the frame, or it re-triggers instantly.
      return {
        ...clearHold(context),
        state: "WAITING_FOR_REMOVAL",
        duplicateCount: context.duplicateCount + 1,
        rejections: ["DUPLICATE"],
        emptyFrames: 0,
      };

    case "CAPTURE_FAILED":
      // Nothing was stored, so nothing has to be removed: go straight back to
      // searching rather than stranding the teacher behind a removal gate.
      return {
        ...clearHold(context),
        state: "SEARCHING",
        lastError: event.error,
        rejections: [],
        emptyFrames: 0,
      };

    case "CONFIRMATION_ELAPSED":
      if (context.state !== "CAPTURED") return context;
      return { ...context, state: "WAITING_FOR_REMOVAL", emptyFrames: 0 };

    case "RESET":
      return initialContext();

    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}
