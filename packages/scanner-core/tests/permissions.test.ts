import { describe, expect, it } from "vitest";

import {
  checkPreconditions,
  classifyCameraError,
  isLocalhost,
  isRetryableWithRelaxedConstraints,
  type CameraFailure,
} from "../src/permissions";
import { cameraConstraints } from "../src/camera";
import { CAMERA_GUIDANCE } from "../src/feedback";

const SECURE = {
  isSecureContext: true,
  hasMediaDevices: true,
  hasGetUserMedia: true,
  hostname: "samajh.local",
};

describe("preconditions", () => {
  it("accepts a secure context with a working mediaDevices", () => {
    expect(checkPreconditions(SECURE)).toEqual({ ok: true, failure: null });
  });

  it("names the LAN-over-http case rather than reporting a generic failure", () => {
    // The realistic demo failure: teacher's phone pointed at the laptop's IP.
    const result = checkPreconditions({
      ...SECURE,
      isSecureContext: false,
      hostname: "192.168.1.42",
    });
    expect(result).toEqual({ ok: false, failure: "insecure-context" });
  });

  it("treats localhost as secure even when isSecureContext is false", () => {
    for (const hostname of ["localhost", "127.0.0.1", "[::1]", "app.localhost"]) {
      expect(isLocalhost(hostname)).toBe(true);
      expect(
        checkPreconditions({ ...SECURE, isSecureContext: false, hostname }).ok,
      ).toBe(true);
    }
  });

  it("does not mistake a hostname that merely contains localhost", () => {
    expect(isLocalhost("localhost.attacker.example")).toBe(false);
    expect(isLocalhost("notlocalhost")).toBe(false);
    expect(isLocalhost(undefined)).toBe(false);
  });

  it("reports an unsupported browser separately from a denied prompt", () => {
    expect(
      checkPreconditions({ ...SECURE, hasGetUserMedia: false }).failure,
    ).toBe("unsupported");
    expect(
      checkPreconditions({ ...SECURE, hasMediaDevices: false }).failure,
    ).toBe("unsupported");
  });

  it("checks the context before the API, so http never reads as unsupported", () => {
    const result = checkPreconditions({
      isSecureContext: false,
      hasMediaDevices: false,
      hasGetUserMedia: false,
      hostname: "192.168.1.42",
    });
    // On plain http some browsers delete mediaDevices entirely. Reporting
    // "unsupported" there would send the teacher hunting for another browser
    // instead of fixing the URL.
    expect(result.failure).toBe("insecure-context");
  });
});

describe("error classification", () => {
  const cases: Array<[string, CameraFailure]> = [
    ["NotAllowedError", "denied"],
    ["PermissionDeniedError", "denied"],
    ["NotFoundError", "no-camera"],
    ["DevicesNotFoundError", "no-camera"],
    ["NotReadableError", "camera-busy"],
    ["TrackStartError", "camera-busy"],
    ["OverconstrainedError", "constraints-unsatisfiable"],
    ["SecurityError", "insecure-context"],
    ["AbortError", "unknown"],
  ];

  it.each(cases)("maps %s to %s", (name, expected) => {
    expect(classifyCameraError({ name })).toBe(expected);
  });

  it("survives non-Error rejections", () => {
    expect(classifyCameraError(undefined)).toBe("unknown");
    expect(classifyCameraError("boom")).toBe("unknown");
    expect(classifyCameraError(null)).toBe("unknown");
  });

  it("retries only when different constraints could plausibly work", () => {
    expect(isRetryableWithRelaxedConstraints("constraints-unsatisfiable")).toBe(true);
    for (const failure of ["denied", "no-camera", "camera-busy", "unknown"] as const) {
      expect(isRetryableWithRelaxedConstraints(failure)).toBe(false);
    }
  });
});

describe("constraint policy", () => {
  // The ladder was removed on purpose (see the note in permissions.ts): an
  // `exact` facingMode throws OverconstrainedError, and a rapid second
  // getUserMedia is one way iOS loses the permission prompt entirely. The
  // replacement asks once, with `ideal`, and switches cameras by deviceId.
  it("asks for the rear camera once, with ideal, never exact", () => {
    const constraints = cameraConstraints();
    const video = constraints.video as Record<string, unknown>;
    expect(video.facingMode).toEqual({ ideal: "environment" });
    expect(JSON.stringify(constraints)).not.toContain("exact");
  });

  it("never requests audio — a scanner has no reason to open a microphone", () => {
    expect(cameraConstraints().audio).toBe(false);
    expect(cameraConstraints("rear-2").audio).toBe(false);
  });
});

describe("guidance", () => {
  it("has actionable Urdu for every camera failure", () => {
    const failures: CameraFailure[] = [
      "unsupported",
      "insecure-context",
      "denied",
      "no-camera",
      "camera-busy",
      "constraints-unsatisfiable",
      "unknown",
    ];
    for (const failure of failures) {
      const guidance = CAMERA_GUIDANCE[failure];
      expect(guidance.en.length).toBeGreaterThan(0);
      // Urdu, not a transliteration or an English fallback.
      expect(guidance.ur).toMatch(/[؀-ۿ]/);
    }
  });
});
