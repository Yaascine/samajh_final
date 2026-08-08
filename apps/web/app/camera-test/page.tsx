"use client";

/**
 * Minimal camera probe. Deliberately bypasses the whole Samajh scanner:
 * no state machine, no camera hooks, no overlays, no video adapter.
 *
 * Purpose: decide between
 *   A) iPhone Safari can reach the camera through the tunnel, and the
 *      scanner architecture is what breaks it, or
 *   B) iOS Safari cannot open the camera on this page at all.
 *
 * Every result is written into the page as it happens.
 */

import { useRef } from "react";

export default function CameraTestPage() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);

  function write(line: string): void {
    if (logRef.current) {
      const el = document.createElement("div");
      el.textContent = `[${Math.round(performance.now())}ms] ${line}`;
      logRef.current.appendChild(el);
    }
  }

  async function onStart(): Promise<void> {
    const video = videoRef.current;
    write("BUTTON_CLICKED");
    write(`isSecureContext = ${window.isSecureContext}`);
    const md = navigator.mediaDevices;
    write(`mediaDevices exists = ${md !== null && md !== undefined}`);
    write(`getUserMedia exists = ${typeof md?.getUserMedia === "function"}`);
    write(`video element exists = ${video !== null}`);

    if (!video || !md || typeof md.getUserMedia !== "function") {
      write("ABORT — no video element or no getUserMedia");
      return;
    }

    write("GETUSERMEDIA_CALLING");
    let stream: MediaStream;
    try {
      stream = await md.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : String(err);
      const message = err instanceof Error ? err.message : String(err);
      write(`GETUSERMEDIA_ERROR name = ${name}`);
      write(`GETUSERMEDIA_ERROR message = ${message}`);
      return;
    }

    write("GETUSERMEDIA_RESOLVED");
    const tracks = stream.getTracks();
    const videoTracks = stream.getVideoTracks();
    write(`total tracks = ${tracks.length}`);
    write(`video tracks = ${videoTracks.length}`);

    const settings = videoTracks[0]?.getSettings?.();
    write(
      `settings = ${JSON.stringify({
        width: settings?.width,
        height: settings?.height,
        deviceId: settings?.deviceId ? "present" : "absent",
        facingMode: settings?.facingMode,
      })}`,
    );

    video.srcObject = stream;
    write("SRCOBJECT_ATTACHED");

    try {
      await video.play();
      write("VIDEO_PLAYING");
    } catch (err) {
      const name = err instanceof Error ? err.name : String(err);
      const message = err instanceof Error ? err.message : String(err);
      write(`PLAY_ERROR name = ${name}`);
      write(`PLAY_ERROR message = ${message}`);
      return;
    }

    write(
      `video readyState=${video.readyState} videoWidth=${video.videoWidth} videoHeight=${video.videoHeight}`,
    );
    write("DONE");
  }

  return (
    <main style={{ padding: "16px", fontFamily: "system-ui, sans-serif" }}>
      <h2 style={{ fontSize: "1.1rem", margin: "0 0 8px" }}>Camera probe</h2>
      <button
        type="button"
        onClick={onStart}
        style={{
          fontSize: "1rem",
          padding: "14px 20px",
          margin: "0 0 16px",
        }}
      >
        Start camera
      </button>
      <video
        ref={videoRef}
        muted
        autoPlay
        playsInline
        style={{
          width: "100%",
          maxWidth: "360px",
          background: "#000",
          borderRadius: "8px",
        }}
      />
      <pre
        ref={logRef}
        style={{
          marginTop: "16px",
          background: "#0b0f14",
          color: "#d7f5e3",
          padding: "12px",
          borderRadius: "8px",
          fontSize: "0.75rem",
          lineHeight: "1.6",
          whiteSpace: "pre-wrap",
          minHeight: "120px",
        }}
      />
    </main>
  );
}
