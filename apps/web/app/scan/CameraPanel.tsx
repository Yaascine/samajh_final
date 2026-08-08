"use client";

import { useEffect, useRef } from "react";

import {
  CAMERA_GUIDANCE,
  PERMISSION_RECOVERY,
  detectBrowserFamily,
  failureCode,
  type CameraFailure,
  type CameraLogEntry,
} from "@samajh/scanner-core";

import type { CameraStatus } from "@/lib/useCamera";
import { attachDebugElement, registerDebug } from "@/lib/debug";

/**
 * Bulletproof camera panel.
 *
 * Two iOS-specific problems made the original work on desktop and break on
 * a real phone:
 *
 * 1. iOS Safari creates a system-level playback layer for every `<video>`
 *    element with `playsInline`, even when srcObject is null. That layer
 *    intercepts all touches within the frame and discards them — React's
 *    synthetic event delegation never sees a click anywhere inside the
 *    viewport. Our fix: the parent hides the video when the camera is not
 *    live, so nothing blocks the blocker.
 *
 * 2. Even once the touch reaches the button, a chain of `useCallback`
 *    closures can lose the "user gesture" bit on some iOS builds. Our fix:
 *    native `addEventListener` on the button ref, inside a single
 *    synchronous path, and a visible debug register written directly to the
 *    DOM so the teacher sees every stage regardless of React rendering.
 */

export interface CameraPanelProps {
  status: CameraStatus;
  failure: CameraFailure | null;
  log: CameraLogEntry[];
  canSwitch: boolean;
  showLog: boolean;
  onStart: () => void;
  onRetry: () => void;
  onSwitch: () => void;
  onToggleLog: () => void;
}

function StageLog({ log }: { log: CameraLogEntry[] }) {
  if (log.length === 0) {
    return <p className="stagelog empty">No camera stages recorded yet.</p>;
  }
  return (
    <ol className="stagelog">
      {log.map((entry, i) => (
        <li key={`${entry.stage}-${i}`} className={entry.ok ? "ok" : "bad"}>
          <span className="mark">{entry.ok ? "✓" : "✕"}</span>
          <span className="stage">{entry.stage}</span>
          <span className="detail">{entry.detail}</span>
          <span className="at">{entry.at}ms</span>
        </li>
      ))}
    </ol>
  );
}

export function CameraPanel({
  status,
  failure,
  log,
  canSwitch,
  showLog,
  onStart,
  onRetry,
  onSwitch,
  onToggleLog,
}: CameraPanelProps) {
  const startBtnRef = useRef<HTMLButtonElement | null>(null);
  const retryBtnRef = useRef<HTMLButtonElement | null>(null);
  const switchBtnRef = useRef<HTMLButtonElement | null>(null);
  const debugRef = useRef<HTMLDivElement | null>(null);

  /* Native event listeners — bypass React synthetic delegation, which
   * iOS Safari blocks when a sibling video's system playback layer
   * intercepts touches. */
  useEffect(() => {
    const startBtn = startBtnRef.current;
    const retryBtn = retryBtnRef.current;
    const switchBtn = switchBtnRef.current;
    attachDebugElement(debugRef.current);

    const wrap = (handler: () => void, label: string) => (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      registerDebug(`CLICK_HANDLER — ${label}`, false);
      handler();
    };

    const onStartNative = wrap(onStart, "Start camera");
    const onRetryNative = wrap(onRetry, "Retry");
    const onSwitchNative = wrap(onSwitch, "Switch camera");

    startBtn?.addEventListener("click", onStartNative);
    startBtn?.addEventListener("touchend", onStartNative);
    retryBtn?.addEventListener("click", onRetryNative);
    retryBtn?.addEventListener("touchend", onRetryNative);
    switchBtn?.addEventListener("click", onSwitchNative);
    switchBtn?.addEventListener("touchend", onSwitchNative);

    return () => {
      startBtn?.removeEventListener("click", onStartNative);
      startBtn?.removeEventListener("touchend", onStartNative);
      retryBtn?.removeEventListener("click", onRetryNative);
      retryBtn?.removeEventListener("touchend", onRetryNative);
      switchBtn?.removeEventListener("click", onSwitchNative);
      switchBtn?.removeEventListener("touchend", onSwitchNative);
    };
  }, [onStart, onRetry, onSwitch]);

  if (status === "live") return null;

  const family =
    typeof navigator === "undefined"
      ? "other"
      : detectBrowserFamily(navigator.userAgent);
  const recovery = PERMISSION_RECOVERY[family];
  const guidance = failure ? CAMERA_GUIDANCE[failure] : null;

  return (
    <div className="blocker">
      {status === "idle" ? (
        <>
          <p className="ur">پرچے سکین کرنے کے لیے کیمرہ شروع کریں۔</p>
          <p className="en">
            The camera opens only when you tap — iPhones ignore a request the
            page makes on its own.
          </p>
          <button ref={startBtnRef} className="primary big" type="button">
            Start camera · کیمرہ شروع کریں
          </button>
        </>
      ) : null}

      {status === "starting" ? (
        <>
          <p className="ur">کیمرہ شروع ہو رہا ہے…</p>
          <p className="en">
            Allow camera access if your browser asks. This gives up after 8
            seconds rather than waiting forever.
          </p>
          <StageLog log={log} />
        </>
      ) : null}

      {status === "failed" && failure ? (
        <>
          <p className="ur">{guidance!.ur}</p>
          <p className="en">{guidance!.en}</p>
          <p className="code">{failureCode(failure)}</p>

          <div className="actions">
            <button ref={retryBtnRef} className="primary" type="button">
              Retry camera
            </button>
            {canSwitch ? (
              <button ref={switchBtnRef} className="ghost" type="button">
                Switch camera
              </button>
            ) : null}
            <button
              className="ghost"
              type="button"
              onClick={() => {
                registerDebug("toggle log tapped", false);
                onToggleLog();
              }}
            >
              {showLog ? "Hide details" : "Camera details"}
            </button>
          </div>

          {failure === "denied" ? (
            <div className="recovery">
              <p className="en strong">
                Your browser has already blocked the camera for this site, so it
                will not ask again. To clear it:
              </p>
              <ol className="en">
                {recovery.en.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <ol className="ur">
                {recovery.ur.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          ) : null}

          {showLog ? <StageLog log={log} /> : null}
        </>
      ) : null}

      <div ref={debugRef} className="stagelog" data-phase="idle" />
    </div>
  );
}