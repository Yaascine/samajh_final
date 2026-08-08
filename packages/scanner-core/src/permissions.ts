/**
 * Camera preconditions and failure classification.
 *
 * Split out from the React layer because the interesting part — deciding what
 * went wrong and whether retrying differently could help — is pure logic, and
 * because the single most likely failure in this project is not a denied
 * prompt. It is a teacher opening the app at `http://192.168.1.x:3000` on a
 * phone, where every browser silently refuses `getUserMedia` regardless of
 * permission. That has to be named, not reported as "unknown error".
 */

export type CameraFailure =
  | "unsupported"
  | "insecure-context"
  | "denied"
  | "no-camera"
  | "camera-busy"
  | "constraints-unsatisfiable"
  // --- failures after permission was granted -----------------------------
  // These four exist because a granted camera is not a working camera, and
  // each of them previously presented as the same black rectangle.
  /** `getUserMedia` resolved but the stream carried no video track. */
  | "no-video-track"
  /** No `loadedmetadata` within the deadline — the stream stalled. */
  | "stream-timeout"
  /** `play()` was rejected, usually autoplay policy. */
  | "playback-blocked"
  /** Playing, but reporting 0×0 — there is nothing to analyse. */
  | "no-dimensions"
  | "unknown";

export type CameraPermissionState = "idle" | "requesting" | "granted" | CameraFailure;

/** The slice of `window`/`navigator` the check actually depends on. */
export interface CameraEnvironment {
  isSecureContext: boolean;
  hasMediaDevices: boolean;
  hasGetUserMedia: boolean;
  /** Hostname, used only to explain *why* a context is insecure. */
  hostname?: string;
}

export interface PreconditionResult {
  ok: boolean;
  failure: CameraFailure | null;
}

/** `localhost` and friends are treated as secure by every browser. */
export function isLocalhost(hostname: string | undefined): boolean {
  if (!hostname) return false;
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    hostname.endsWith(".localhost")
  );
}

export function checkPreconditions(env: CameraEnvironment): PreconditionResult {
  if (!env.isSecureContext && !isLocalhost(env.hostname)) {
    return { ok: false, failure: "insecure-context" };
  }
  if (!env.hasMediaDevices || !env.hasGetUserMedia) {
    return { ok: false, failure: "unsupported" };
  }
  return { ok: true, failure: null };
}

export function readEnvironment(): CameraEnvironment {
  const nav: Navigator | undefined =
    typeof navigator === "undefined" ? undefined : navigator;
  return {
    isSecureContext: typeof window !== "undefined" && window.isSecureContext === true,
    hasMediaDevices: !!nav?.mediaDevices,
    hasGetUserMedia: typeof nav?.mediaDevices?.getUserMedia === "function",
    hostname: typeof location === "undefined" ? undefined : location.hostname,
  };
}

/**
 * Map a `getUserMedia` rejection onto something actionable.
 *
 * The DOMException names are the contract here, not the messages, which differ
 * per browser and per locale.
 */
export function classifyCameraError(error: unknown): CameraFailure {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: unknown }).name)
      : "";

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "PermissionDismissedError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "no-camera";
    case "NotReadableError":
    case "TrackStartError":
      return "camera-busy";
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "constraints-unsatisfiable";
    case "SecurityError":
      return "insecure-context";
    default:
      return "unknown";
  }
}

/** Whether relaxing the constraints and retrying stands any chance. */
export function isRetryableWithRelaxedConstraints(failure: CameraFailure): boolean {
  return failure === "constraints-unsatisfiable";
}

// The constraint ladder that used to live here is gone. It opened with
// `facingMode: { exact: "environment" }`, which throws on hardware that cannot
// satisfy it and forced a retry — and a second `getUserMedia` in quick
// succession is one of the ways iOS loses the permission prompt entirely.
// `cameraConstraints()` in camera.ts asks once, with `ideal`.
