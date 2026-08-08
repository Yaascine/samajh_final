import { describe, expect, it, vi } from "vitest";

import {
  cameraConstraints,
  detectBrowserFamily,
  failureCode,
  isPermissionFailure,
  startCameraSequence,
  type CameraDeps,
  type CameraStage,
  type MediaStreamLike,
  type MediaStreamTrackLike,
  type VideoAdapter,
} from "../src/camera";
import { CAMERA_GUIDANCE } from "../src/feedback";
import type { CameraFailure } from "../src/permissions";

/**
 * Regression suite for the real-phone failure.
 *
 * The bug that motivated all of this produced no exception, no console output
 * and no state change — the `getUserMedia` promise simply never settled and the
 * viewfinder stayed black. Every test here therefore asserts two things: that
 * the sequence *terminates*, and that it terminates with something nameable on
 * screen. A hang is the failure mode, so "returned at all" is a real assertion.
 */

const SECURE_ENV = {
  isSecureContext: true,
  hasMediaDevices: true,
  hasGetUserMedia: true,
  hostname: "example.trycloudflare.com",
};

function track(over: Partial<MediaStreamTrackLike> = {}): MediaStreamTrackLike {
  return {
    label: "Back Camera",
    stop: vi.fn(),
    getSettings: () => ({ width: 1920, height: 1080, deviceId: "rear-1" }),
    ...over,
  };
}

function stream(tracks: MediaStreamTrackLike[]): MediaStreamLike {
  return {
    getVideoTracks: () => tracks,
    getTracks: () => tracks,
  };
}

interface VideoOptions {
  metadata?: boolean;
  playRejects?: unknown;
  width?: number;
  height?: number;
}

function video(options: VideoOptions = {}): VideoAdapter & { detached: boolean } {
  const adapter = {
    detached: false,
    attach: vi.fn(),
    waitForMetadata: vi.fn(async () => options.metadata ?? true),
    play: vi.fn(async () => {
      if (options.playRejects) throw options.playRejects;
    }),
    dimensions: () => ({ width: options.width ?? 1920, height: options.height ?? 1080 }),
    readyState: () => (options.metadata === false ? 0 : 4),
    detach: vi.fn(() => {
      adapter.detached = true;
    }),
  };
  return adapter;
}

function deps(over: Partial<CameraDeps> = {}): CameraDeps {
  let clock = 0;
  return {
    environment: SECURE_ENV,
    getUserMedia: vi.fn(async () => stream([track()])),
    video: video(),
    now: () => (clock += 10),
    ...over,
  };
}

const stages = (result: { log: Array<{ stage: CameraStage }> }) =>
  result.log.map((entry) => entry.stage);

describe("the happy path", () => {
  it("reaches a working camera and records every stage on the way", async () => {
    const result = await startCameraSequence(deps());

    expect(result.ok).toBe(true);
    expect(result.failure).toBeNull();
    expect(result.trackCount).toBe(1);
    expect(result.trackLabel).toBe("Back Camera");
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);

    // Successes are logged too. Knowing a stage passed is what distinguishes
    // "never asked" from "asked and got nothing".
    expect(stages(result)).toEqual([
      "secure-context",
      "media-devices",
      "request",
      "stream",
      "tracks",
      "attach",
      "metadata",
      "play",
      "dimensions",
    ]);
    expect(result.log.every((entry) => entry.ok)).toBe(true);
  });

  it("asks for the rear camera with ideal, never exact", async () => {
    const constraints = cameraConstraints();
    expect(constraints).toEqual({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });
    // `exact` throws OverconstrainedError on hardware that cannot satisfy it,
    // which forces a second getUserMedia — and a rapid second call is one way
    // iOS loses the permission prompt outright.
    expect(JSON.stringify(constraints)).not.toContain("exact");
  });

  it("pins a specific camera when switching", () => {
    expect(cameraConstraints("rear-2")).toEqual({
      video: { deviceId: { exact: "rear-2" } },
      audio: false,
    });
  });
});

describe("getUserMedia rejection", () => {
  const cases: Array<[string, CameraFailure]> = [
    ["NotAllowedError", "denied"],
    ["NotFoundError", "no-camera"],
    ["NotReadableError", "camera-busy"],
    ["OverconstrainedError", "constraints-unsatisfiable"],
    ["AbortError", "unknown"],
  ];

  it.each(cases)("turns %s into %s with a shown code", async (name, expected) => {
    const result = await startCameraSequence(
      deps({
        getUserMedia: vi.fn(async () => {
          throw Object.assign(new Error("nope"), { name });
        }),
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.failure).toBe(expected);
    expect(CAMERA_GUIDANCE[expected].ur).toMatch(/[؀-ۿ]/);

    const request = result.log.filter((entry) => entry.stage === "request");
    expect(request.at(-1)!.ok).toBe(false);
    expect(request.at(-1)!.detail).toContain(name);
    expect(request.at(-1)!.detail).toContain(failureCode(expected));
  });

  it("does not leak the browser's error message onto the screen", async () => {
    const result = await startCameraSequence(
      deps({
        getUserMedia: vi.fn(async () => {
          throw Object.assign(
            new Error("Requested device /dev/video0 owned by user local-user"),
            { name: "NotReadableError" },
          );
        }),
      }),
    );
    const text = result.log.map((entry) => entry.detail).join(" ");
    expect(text).not.toContain("local-user");
    expect(text).not.toContain("/dev/video0");
  });
});

describe("failures after permission was granted", () => {
  it("names a stream that carries no video track", async () => {
    const stopped = vi.fn();
    const empty = { getVideoTracks: () => [], getTracks: () => [{ label: "", stop: stopped }] };
    const result = await startCameraSequence(
      deps({ getUserMedia: vi.fn(async () => empty as MediaStreamLike) }),
    );

    expect(result.failure).toBe("no-video-track");
    expect(failureCode("no-video-track")).toBe("CAMERA_NO_VIDEO_TRACK");
    expect(result.log.find((e) => e.stage === "tracks")!.detail).toContain("0 video tracks");
    // The camera must not be left running behind a failure.
    expect(stopped).toHaveBeenCalled();
  });

  it("gives up on a stalled stream instead of waiting forever", async () => {
    const adapter = video({ metadata: false });
    const tracks = [track()];
    const result = await startCameraSequence(
      deps({ video: adapter, getUserMedia: vi.fn(async () => stream(tracks)) }),
      { metadataTimeoutMs: 8_000 },
    );

    // The exact string the operator was told to look for.
    expect(failureCode(result.failure!)).toBe("CAMERA_STREAM_TIMEOUT");
    expect(result.ok).toBe(false);
    expect(adapter.waitForMetadata).toHaveBeenCalledWith(8_000);
    expect(result.log.find((e) => e.stage === "metadata")!.detail).toContain("8000 ms");
    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(adapter.detached).toBe(true);
  });

  it("abandons a permission request that never settles", async () => {
    // The original phone failure, in one line: Safari never resolves the
    // promise and never rejects it. The metadata timeout cannot help because
    // there is no stream yet to wait on.
    const getUserMedia = vi.fn(() => new Promise<MediaStreamLike>(() => {}));

    const result = await startCameraSequence(
      deps({ getUserMedia }),
      { getUserMediaTimeoutMs: 1_500 },
    );

    expect(result.ok).toBe(false);
    expect(result.failure).toBe("stream-timeout");
    expect(failureCode(result.failure!)).toBe("CAMERA_STREAM_TIMEOUT");
    const request = result.log.filter((e) => e.stage === "request").at(-1)!;
    expect(request.ok).toBe(false);
    expect(request.detail).toContain("1500 ms");
    // Nothing to detach — the camera was never granted.
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it("names a rejected play() rather than showing a black element", async () => {
    const adapter = video({
      playRejects: Object.assign(new Error("blocked"), { name: "NotAllowedError" }),
    });
    const result = await startCameraSequence(deps({ video: adapter }));

    expect(result.failure).toBe("playback-blocked");
    expect(failureCode("playback-blocked")).toBe("CAMERA_PLAYBACK_BLOCKED");
    const play = result.log.find((e) => e.stage === "play")!;
    expect(play.ok).toBe(false);
    expect(play.detail).toContain("NotAllowedError");
  });

  it("refuses a stream that plays but reports no dimensions", async () => {
    // Analysis on a 0x0 frame reads as an empty desk forever, which looks like
    // a broken scanner rather than a broken camera.
    const result = await startCameraSequence(
      deps({ video: video({ width: 0, height: 0 }) }),
    );

    expect(result.failure).toBe("no-dimensions");
    expect(result.log.find((e) => e.stage === "dimensions")!.detail).toContain("0×0");
  });

  it("classifies post-grant failures separately from permission failures", () => {
    for (const failure of ["denied", "insecure-context", "unsupported", "no-camera"] as const) {
      expect(isPermissionFailure(failure)).toBe(true);
    }
    for (const failure of [
      "stream-timeout",
      "playback-blocked",
      "no-video-track",
      "no-dimensions",
      "camera-busy",
    ] as const) {
      expect(isPermissionFailure(failure)).toBe(false);
    }
  });
});

describe("preconditions", () => {
  it("logs the secure-context verdict before anything else is attempted", async () => {
    const getUserMedia = vi.fn();
    const result = await startCameraSequence(
      deps({
        environment: { ...SECURE_ENV, isSecureContext: false, hostname: "192.168.1.20" },
        getUserMedia,
      }),
    );

    expect(result.failure).toBe("insecure-context");
    expect(getUserMedia).not.toHaveBeenCalled();
    const secure = result.log[0]!;
    expect(secure.stage).toBe("secure-context");
    expect(secure.ok).toBe(false);
    expect(secure.detail).toContain("192.168.1.20");
  });

  it("still reports secure-context as passing on localhost over http", async () => {
    const result = await startCameraSequence(
      deps({
        environment: { ...SECURE_ENV, isSecureContext: false, hostname: "localhost" },
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.log[0]!.ok).toBe(true);
  });

  it("records which half of the API is missing", async () => {
    const result = await startCameraSequence(
      deps({ environment: { ...SECURE_ENV, hasGetUserMedia: false } }),
    );
    expect(result.failure).toBe("unsupported");
    expect(result.log[1]!.detail).toContain("getUserMedia=false");
  });
});

describe("retry after failure", () => {
  it("succeeds on a second attempt once permission is granted", async () => {
    let attempt = 0;
    const getUserMedia = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      }
      return stream([track()]);
    });

    const first = await startCameraSequence(deps({ getUserMedia }));
    expect(first.ok).toBe(false);
    expect(first.failure).toBe("denied");

    // A retry is a fresh sequence with a fresh log, not an accumulation.
    const second = await startCameraSequence(deps({ getUserMedia }));
    expect(second.ok).toBe(true);
    expect(second.log.every((entry) => entry.ok)).toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("recovers from a timeout when the camera starts on the retry", async () => {
    const first = await startCameraSequence(deps({ video: video({ metadata: false }) }));
    expect(failureCode(first.failure!)).toBe("CAMERA_STREAM_TIMEOUT");

    const second = await startCameraSequence(deps());
    expect(second.ok).toBe(true);
  });

  it("always terminates — every failure path returns a result", async () => {
    // The original bug was a promise that never settled. Anything that leaves
    // this function without returning is the bug coming back.
    const scenarios = [
      deps({
        getUserMedia: vi.fn(async () => {
          throw Object.assign(new Error("x"), { name: "NotAllowedError" });
        }),
      }),
      deps({ getUserMedia: vi.fn(async () => stream([])) }),
      deps({ video: video({ metadata: false }) }),
      deps({ video: video({ playRejects: new Error("x") }) }),
      deps({ video: video({ width: 0 }) }),
      deps({ environment: { ...SECURE_ENV, isSecureContext: false, hostname: "10.0.0.1" } }),
    ];

    for (const scenario of scenarios) {
      const result = await Promise.race([
        startCameraSequence(scenario, { metadataTimeoutMs: 50 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("hung")), 2_000)),
      ]);
      expect((result as { failure: CameraFailure }).failure).not.toBeNull();
      expect((result as { log: unknown[] }).log.length).toBeGreaterThan(0);
    }
  });
});

describe("recovery instructions", () => {
  it("identifies iOS browsers correctly despite every UA claiming Safari", () => {
    const iphoneSafari =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
    const iphoneChrome =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1";
    const android =
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";

    expect(detectBrowserFamily(iphoneSafari)).toBe("safari");
    expect(detectBrowserFamily(iphoneChrome)).toBe("chrome");
    expect(detectBrowserFamily(android)).toBe("chrome");
    expect(detectBrowserFamily("Mozilla/5.0 ... Firefox/128.0")).toBe("firefox");
  });
});
