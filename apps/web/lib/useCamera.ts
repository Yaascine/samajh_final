"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { registerDebug } from "./debug";
import {
  METADATA_TIMEOUT_MS,
  readEnvironment,
  startCameraSequence,
  type CameraFailure,
  type CameraLogEntry,
  type MediaStreamLike,
} from "@samajh/scanner-core";

import { domVideoAdapter } from "./videoAdapter";

export type CameraStatus = "idle" | "starting" | "live" | "failed";

export interface CameraTrackInfo {
  label: string;
  width: number;
  height: number;
}

export interface CameraDevice {
  deviceId: string;
  label: string;
}

export interface UseCameraResult {
  status: CameraStatus;
  failure: CameraFailure | null;
  log: CameraLogEntry[];
  track: CameraTrackInfo | null;
  devices: CameraDevice[];
  activeDeviceId: string | null;
  canSwitch: boolean;
  /** Must be called from a user gesture. See the comment below. */
  start: (deviceId?: string) => Promise<void>;
  retry: () => Promise<void>;
  switchCamera: () => Promise<void>;
  stop: () => void;
}

/**
 * Opens the camera, **only when asked**.
 *
 * There is deliberately no auto-start effect. Starting on mount is what broke
 * this on a real iPhone: Safari answers a non-gesture `getUserMedia` by
 * neither prompting nor rejecting, so the app sat in a "requesting" state
 * forever behind a black rectangle. Every entry point here traces back to a
 * tap.
 */
export function useCamera(
  videoRef: React.RefObject<HTMLVideoElement | null>,
): UseCameraResult {
  const [status, setStatus] = useState<CameraStatus>("idle");
  const [failure, setFailure] = useState<CameraFailure | null>(null);
  const [log, setLog] = useState<CameraLogEntry[]>([]);
  const [track, setTrack] = useState<CameraTrackInfo | null>(null);
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);

  const streamRef = useRef<MediaStreamLike | null>(null);
  const busyRef = useRef(false);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    const video = videoRef.current;
    if (video) video.srcObject = null;
    setStatus("idle");
    setTrack(null);
  }, [videoRef]);

  const start = useCallback(
    async (deviceId?: string) => {
      registerDebug("SCANNER_ONSTART — useCamera.start() entered");

      if (busyRef.current) {
        registerDebug("BUSY_GUARD — already starting, aborting", true);
        return;
      }

      const video = videoRef.current;
      if (!video) {
        registerDebug("NULL_VIDEO — videoRef.current is null", true);
        setStatus("failed");
        setFailure("unknown");
        setLog([
          {
            stage: "secure-context",
            ok: false,
            detail: "Video element not found. Reload.",
            at: Math.round(performance.now()),
          },
        ]);
        return;
      }
      registerDebug("USECAMERA_START — video element found");

      busyRef.current = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;

      setStatus("starting");
      setFailure(null);
      setLog([]);

      try {
        registerDebug("GETUSERMEDIA_CALL — about to call getUserMedia");

        const result = await startCameraSequence(
          {
            environment: readEnvironment(),
            getUserMedia: (constraints) => {
              registerDebug("GETUSERMEDIA_CALL — browser getUserMedia invoked");
              return navigator.mediaDevices.getUserMedia(
                constraints as MediaStreamConstraints,
              ) as unknown as Promise<MediaStreamLike>;
            },
            video: domVideoAdapter(video),
            now: () => Math.round(performance.now()),
          },
          { deviceId, metadataTimeoutMs: METADATA_TIMEOUT_MS },
        );

        setLog(result.log);

        if (!result.ok) {
          registerDebug(`GETUSERMEDIA_FAIL — ${result.failure}`, true);
          setFailure(result.failure);
          setStatus("failed");
          return;
        }

        registerDebug("GETUSERMEDIA_SUCCESS — stream obtained");
        registerDebug("VIDEO_ATTACHED — srcObject + metadata done");
        registerDebug("VIDEO_PLAYING — play() resolved");
        registerDebug("METADATA_READY — dimensions received");
        registerDebug("STATE_LIVE — scanner live");

        streamRef.current = result.stream;
        setTrack({
          label: result.trackLabel ?? "camera",
          width: result.width,
          height: result.height,
        });
        setStatus("live");

        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          const cameras = all
            .filter((d) => d.kind === "videoinput")
            .map((d, i) => ({
              deviceId: d.deviceId,
              label: d.label || `Camera ${i + 1}`,
            }));
          setDevices(cameras);
          const settings = result.stream?.getVideoTracks()[0]?.getSettings?.();
          setActiveDeviceId(settings?.deviceId ?? deviceId ?? null);
        } catch {
          // enumerateDevices is a convenience; losing it must not fail.
        }
      } catch (err) {
        const name = err instanceof Error ? err.name : String(err);
        const msg = err instanceof Error ? err.message : "";
        registerDebug(`ERR_EXCEPTION — ${name}: ${msg}`, true);
        setFailure("unknown");
        setStatus("failed");
        setLog([
          {
            stage: "secure-context",
            ok: false,
            detail: `ERR: ${name} — ${msg}`,
            at: Math.round(performance.now()),
          },
        ]);
      } finally {
        busyRef.current = false;
      }
    },
    [videoRef],
  );

  const retry = useCallback(() => start(activeDeviceId ?? undefined), [
    activeDeviceId,
    start,
  ]);

  const switchCamera = useCallback(async () => {
    if (devices.length < 2) return;
    const index = devices.findIndex((d) => d.deviceId === activeDeviceId);
    const next = devices[(index + 1) % devices.length]!;
    await start(next.deviceId);
  }, [activeDeviceId, devices, start]);

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    },
    [],
  );

  return {
    status,
    failure,
    log,
    track,
    devices,
    activeDeviceId,
    canSwitch: devices.length > 1,
    start,
    retry,
    switchCamera,
    stop,
  };
}
