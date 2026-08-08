/**
 * Camera startup, as an inspectable sequence.
 *
 * Written after a real-phone failure that synthetic tests could not have
 * caught. The scanner called `getUserMedia` from a mount effect, with no user
 * gesture. iOS Safari answers that by neither prompting nor rejecting: the
 * promise never settles. Nothing threw, so no error state was ever entered, no
 * message was shown, and the viewfinder stayed black indefinitely.
 *
 * Two rules follow, and both are structural rather than advisory:
 *
 * 1. **Every stage is recorded**, including the ones that succeed. A camera
 *    that fails silently is indistinguishable from one that was never asked,
 *    and the difference is the whole diagnosis.
 * 2. **Every wait has a deadline.** A promise that never settles must become a
 *    visible failure, not a black rectangle.
 *
 * The sequence takes its browser interactions as injected dependencies, so all
 * of it — permission refusal, a stream with no video track, blocked playback,
 * a metadata timeout, zero dimensions — is testable from Node.
 */

import {
  checkPreconditions,
  classifyCameraError,
  type CameraEnvironment,
  type CameraFailure,
} from "./permissions";

export type CameraStage =
  | "secure-context"
  | "media-devices"
  | "request"
  | "stream"
  | "tracks"
  | "attach"
  | "metadata"
  | "play"
  | "dimensions";

export interface CameraLogEntry {
  stage: CameraStage;
  ok: boolean;
  /** Short, safe to show on screen. Never contains a raw browser message. */
  detail: string;
  at: number;
}

/** Minimal shapes, so the sequence does not depend on DOM lib types. */
export interface MediaStreamTrackLike {
  label: string;
  stop(): void;
  getSettings?(): {
    width?: number;
    height?: number;
    frameRate?: number;
    deviceId?: string;
  };
}

export interface MediaStreamLike {
  getVideoTracks(): MediaStreamTrackLike[];
  getTracks(): MediaStreamTrackLike[];
}

/** The video element, reduced to what startup actually needs. */
export interface VideoAdapter {
  attach(stream: MediaStreamLike): void;
  /** Resolves true on metadata, false if `timeoutMs` elapsed first. */
  waitForMetadata(timeoutMs: number): Promise<boolean>;
  play(): Promise<void>;
  dimensions(): { width: number; height: number };
  readyState(): number;
  detach(): void;
}

export interface CameraDeps {
  environment: CameraEnvironment;
  getUserMedia(constraints: unknown): Promise<MediaStreamLike>;
  video: VideoAdapter;
  now(): number;
}

export interface CameraStartOptions {
  /** Pin a specific camera, for the switch-camera action. */
  deviceId?: string;
  /** How long `loadedmetadata` may take after the stream resolves. */
  metadataTimeoutMs?: number;
  /** How long the permission request itself may take before it is abandoned. */
  getUserMediaTimeoutMs?: number;
}

export interface CameraStartResult {
  ok: boolean;
  failure: CameraFailure | null;
  log: CameraLogEntry[];
  stream: MediaStreamLike | null;
  trackCount: number;
  trackLabel: string | null;
  width: number;
  height: number;
}

/** PRD-facing constant: how long a stalled stream is tolerated. */
export const METADATA_TIMEOUT_MS = 8_000;

/**
 * How long the browser may take to answer the permission request itself.
 *
 * The original failure was Safari answering a non-gesture `getUserMedia`
 * by never settling the promise — no prompt, no rejection. The metadata
 * timeout only fires *after* a stream exists, so a request that never
 * resolves would still sit in "starting" forever. Every wait gets a
 * deadline, including this one.
 */
export const GET_USERMEDIA_TIMEOUT_MS = 8_000;

/**
 * The constraint set.
 *
 * `ideal` rather than `exact`. An exact facingMode throws
 * `OverconstrainedError` on hardware that cannot satisfy it, which then needs
 * a retry ladder — and on iOS a second `getUserMedia` in quick succession is
 * one of the ways the permission prompt goes missing. `ideal` asks for the
 * rear camera and accepts whatever the device actually has.
 */
export function cameraConstraints(deviceId?: string): {
  video: Record<string, unknown>;
  audio: false;
} {
  return {
    video: deviceId
      ? { deviceId: { exact: deviceId } }
      : { facingMode: { ideal: "environment" } },
    audio: false,
  };
}

/** Stable, greppable identifier shown on screen and in the log. */
export function failureCode(failure: CameraFailure): string {
  return `CAMERA_${failure.replace(/-/g, "_").toUpperCase()}`;
}

/**
 * Did this fail before the camera was ever handed over?
 *
 * Separates "you have not let us in" from "we got in and it did not work" —
 * different states, and completely different advice.
 */
export function isPermissionFailure(failure: CameraFailure): boolean {
  return (
    failure === "denied" ||
    failure === "insecure-context" ||
    failure === "unsupported" ||
    failure === "no-camera"
  );
}

export async function startCameraSequence(
  deps: CameraDeps,
  options: CameraStartOptions = {},
): Promise<CameraStartResult> {
  const metadataTimeout = options.metadataTimeoutMs ?? METADATA_TIMEOUT_MS;
  const getUserMediaTimeout =
    options.getUserMediaTimeoutMs ?? GET_USERMEDIA_TIMEOUT_MS;
  const log: CameraLogEntry[] = [];
  const record = (stage: CameraStage, ok: boolean, detail: string) => {
    log.push({ stage, ok, detail, at: deps.now() });
  };

  const fail = (
    failure: CameraFailure,
    stream: MediaStreamLike | null = null,
  ): CameraStartResult => {
    // Never leave the camera running behind a failure; on a phone that keeps
    // the indicator lit and holds the device against the next attempt.
    stream?.getTracks().forEach((track) => track.stop());
    deps.video.detach();
    return {
      ok: false,
      failure,
      log,
      stream: null,
      trackCount: 0,
      trackLabel: null,
      width: 0,
      height: 0,
    };
  };

  // --- preconditions, always logged even when they pass -----------------
  const secure =
    deps.environment.isSecureContext ||
    isLocalHostname(deps.environment.hostname);
  record(
    "secure-context",
    secure,
    secure
      ? `secure (${deps.environment.hostname ?? "unknown host"})`
      : `insecure (${deps.environment.hostname ?? "unknown host"})`,
  );

  const hasApi =
    deps.environment.hasMediaDevices && deps.environment.hasGetUserMedia;
  record(
    "media-devices",
    hasApi,
    hasApi
      ? "navigator.mediaDevices.getUserMedia present"
      : `mediaDevices=${deps.environment.hasMediaDevices} getUserMedia=${deps.environment.hasGetUserMedia}`,
  );

  const pre = checkPreconditions(deps.environment);
  if (!pre.ok) return fail(pre.failure!);

  // --- permission request ----------------------------------------------
  record(
    "request",
    true,
    options.deviceId
      ? `requesting deviceId ${options.deviceId.slice(0, 8)}…`
      : "requesting facingMode ideal:environment",
  );

  let stream: MediaStreamLike;
  try {
    stream = await withTimeout(
      deps.getUserMedia(cameraConstraints(options.deviceId)),
      getUserMediaTimeout,
    );
  } catch (error) {
    if (error instanceof GetUserMediaTimeout) {
      record(
        "request",
        false,
        `getUserMedia unsettled within ${getUserMediaTimeout} ms`,
      );
      return fail("stream-timeout");
    }
    const failure = classifyCameraError(error);
    const name =
      typeof error === "object" && error !== null && "name" in error
        ? String((error as { name: unknown }).name)
        : "unknown";
    // The DOMException *name* is the contract; its message is browser- and
    // locale-specific and can carry device details, so it is not shown.
    record("request", false, `rejected: ${name} → ${failureCode(failure)}`);
    return fail(failure);
  }

  record("stream", true, "getUserMedia resolved");

  // --- tracks ------------------------------------------------------------
  const videoTracks = stream.getVideoTracks();
  if (videoTracks.length === 0) {
    record("tracks", false, "0 video tracks in the resolved stream");
    return fail("no-video-track", stream);
  }
  const primary = videoTracks[0]!;
  const label = primary.label || "unnamed camera";
  const settings = primary.getSettings?.() ?? {};
  record(
    "tracks",
    true,
    `${videoTracks.length} video track(s): ${label}` +
      (settings.width ? ` ${settings.width}×${settings.height}` : ""),
  );

  // --- attach and wait for metadata -------------------------------------
  deps.video.attach(stream);
  record("attach", true, "srcObject assigned");

  const gotMetadata = await deps.video.waitForMetadata(metadataTimeout);
  if (!gotMetadata) {
    record(
      "metadata",
      false,
      `no loadedmetadata within ${metadataTimeout} ms (readyState ${deps.video.readyState()})`,
    );
    return fail("stream-timeout", stream);
  }
  record("metadata", true, `loadedmetadata, readyState ${deps.video.readyState()}`);

  // --- playback ----------------------------------------------------------
  try {
    await deps.video.play();
  } catch (error) {
    const name =
      typeof error === "object" && error !== null && "name" in error
        ? String((error as { name: unknown }).name)
        : "unknown";
    record("play", false, `play() rejected: ${name}`);
    return fail("playback-blocked", stream);
  }
  record("play", true, "play() resolved");

  // --- dimensions --------------------------------------------------------
  const { width, height } = deps.video.dimensions();
  if (width === 0 || height === 0) {
    record("dimensions", false, `${width}×${height} — nothing to analyse`);
    return fail("no-dimensions", stream);
  }
  record("dimensions", true, `${width}×${height}`);

  return {
    ok: true,
    failure: null,
    log,
    stream,
    trackCount: videoTracks.length,
    trackLabel: label,
    width,
    height,
  };
}

function isLocalHostname(hostname: string | undefined): boolean {
  if (!hostname) return false;
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    hostname.endsWith(".localhost")
  );
}

/** Sentinel: the permission request did not settle in time. */
class GetUserMediaTimeout extends Error {
  constructor() {
    super("getUserMedia did not settle within the timeout");
    this.name = "GetUserMediaTimeout";
  }
}

/** Race a promise against a deadline; the timeout wins, nothing is leaked. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new GetUserMediaTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// --- recovery guidance ---------------------------------------------------

export type BrowserFamily = "safari" | "chrome" | "firefox" | "other";

export function detectBrowserFamily(userAgent: string): BrowserFamily {
  const ua = userAgent.toLowerCase();
  // Order matters: every iOS browser contains "safari", and Chrome's UA
  // contains "safari" too.
  if (ua.includes("firefox") || ua.includes("fxios")) return "firefox";
  if (ua.includes("crios") || ua.includes("chrome") || ua.includes("chromium")) {
    return "chrome";
  }
  if (ua.includes("safari")) return "safari";
  return "other";
}

export interface RecoverySteps {
  en: string[];
  ur: string[];
}

/**
 * What to actually tap, per browser.
 *
 * Once a site's camera permission is denied the browser will not prompt again,
 * so "allow the camera when asked" is useless advice — there is no prompt left
 * to answer. These are the paths that clear it.
 */
export const PERMISSION_RECOVERY: Record<BrowserFamily, RecoverySteps> = {
  safari: {
    en: [
      "Tap the ᴀA button on the left of the address bar.",
      "Choose Website Settings.",
      "Set Camera to Allow, then reload.",
      "Still blocked? Settings app → Safari → Camera → Allow.",
    ],
    ur: [
      "ایڈریس بار کے بائیں جانب ᴀA کے بٹن پر ٹیپ کریں۔",
      "Website Settings منتخب کریں۔",
      "Camera کو Allow پر رکھیں، پھر صفحہ دوبارہ لوڈ کریں۔",
      "اب بھی بند ہے؟ Settings ← Safari ← Camera ← Allow۔",
    ],
  },
  chrome: {
    en: [
      "Tap the lock or tune icon beside the address bar.",
      "Open Permissions, then Camera.",
      "Set it to Allow and reload the page.",
    ],
    ur: [
      "ایڈریس بار کے ساتھ تالے یا ٹیون کے نشان پر ٹیپ کریں۔",
      "Permissions کھولیں، پھر Camera۔",
      "اسے Allow کریں اور صفحہ دوبارہ لوڈ کریں۔",
    ],
  },
  firefox: {
    en: [
      "Tap the lock icon beside the address bar.",
      "Clear the blocked camera permission.",
      "Reload the page and allow the camera.",
    ],
    ur: [
      "ایڈریس بار کے ساتھ تالے کے نشان پر ٹیپ کریں۔",
      "کیمرے کی مسدود اجازت ہٹا دیں۔",
      "صفحہ دوبارہ لوڈ کر کے کیمرے کی اجازت دیں۔",
    ],
  },
  other: {
    en: [
      "Open this site's settings in your browser.",
      "Allow camera access, then reload the page.",
    ],
    ur: [
      "براؤزر میں اس سائٹ کی ترتیبات کھولیں۔",
      "کیمرے کی اجازت دیں، پھر صفحہ دوبارہ لوڈ کریں۔",
    ],
  },
};
