"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CAMERA_GUIDANCE,
  DEFAULT_THRESHOLDS,
  STATUS_GUIDANCE,
  guidanceFor,
  isPermissionFailure,
  type Guidance,
  type ScannerState,
} from "@samajh/scanner-core";

import { useCamera } from "@/lib/useCamera";
import { formatCalibration, useCalibration } from "@/lib/useCalibration";
import { useScanner } from "@/lib/useScanner";
import { useBatchScanner } from "@/lib/useBatchScanner";
import { useQueueSync } from "@/lib/useQueueSync";
import { useLanguage } from "@/lib/i18n";
import { registerDebug } from "@/lib/debug";

import { CameraPanel } from "./CameraPanel";
import { DebugOverlay } from "./DebugOverlay";
import { Overlay } from "./Overlay";

const THRESHOLDS = DEFAULT_THRESHOLDS;

const STATE_GUIDANCE: Partial<Record<ScannerState, Guidance>> = {
  IDLE: STATUS_GUIDANCE.searching,
  REQUESTING_PERMISSION: STATUS_GUIDANCE.searching,
  INITIALIZING_CAMERA: STATUS_GUIDANCE.searching,
  CAPTURING: STATUS_GUIDANCE.capturing,
  PROCESSING_CAPTURE: STATUS_GUIDANCE.capturing,
  CAPTURED: STATUS_GUIDANCE.captured,
  COOLDOWN: STATUS_GUIDANCE.ready,
};

function dotClass(state: ScannerState, blocked: boolean): string {
  if (blocked || state === "CAMERA_ERROR") return "bad";
  if (
    state === "CAPTURED" ||
    state === "CAPTURING" ||
    state === "PROCESSING_CAPTURE" ||
    state === "HOLD_STEADY"
  ) {
    return "ok";
  }
  if (state === "SEARCHING" || state === "COOLDOWN") return "";
  return "warn";
}

export function Scanner({ buildId }: { buildId?: string }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const camera = useCamera(videoRef);
  const [debug, setDebug] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [mode, setMode] = useState<"single" | "batch">("single");
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [availableSessions, setAvailableSessions] = useState<Array<{ id: number; class_name: string | null }>>([]);
  const { language } = useLanguage();
  const calibration = useCalibration();

  // Runs only on the client, after React has taken over the server-rendered
  // DOM. Until this flips, clicks cannot work — so the badge is the direct
  // answer to "is this page hydrated or just visually server-rendered?".
  useEffect(() => {
    setHydrated(true);
  }, []);

  // Analysis is gated on `live`, which the startup sequence only reaches after
  // play() resolved *and* the video reported non-zero dimensions.
  const single = useScanner({
    video: videoRef,
    active: camera.status === "live" && mode === "single",
    thresholds: THRESHOLDS,
    trace: debug,
    sessionId,
  });
  const batch = useBatchScanner({
    video: videoRef,
    active: camera.status === "live" && mode === "batch",
    thresholds: THRESHOLDS,
    trace: debug,
    sessionId,
  });
  const activeScanner = mode === "single" ? single : batch;
  const { context, analysis, queued, shutter, template } = activeScanner;
  const queueSync = useQueueSync(sessionId !== null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setDebug(
      params.get("debug") === "1" || process.env.NEXT_PUBLIC_SAMAJH_DEBUG === "true",
    );
    const requestedSession = Number(params.get("session"));
    setSessionId(Number.isInteger(requestedSession) && requestedSession > 0 ? requestedSession : null);
    if (params.get("mode") === "batch") setMode("batch");
    if (!(Number.isInteger(requestedSession) && requestedSession > 0)) {
      void fetch("/api/sessions", { cache: "no-store" })
        .then((response) => response.ok ? response.json() : [])
        .then(setAvailableSessions)
        .catch(() => undefined);
    }
  }, []);

  // Mirror the camera into the machine. Note there is no auto-start: the
  // machine leaves IDLE only once the teacher has tapped Start camera.
  useEffect(() => {
    const dispatch = mode === "single" ? single.dispatch : batch.dispatch;
    if (camera.status === "starting") {
      dispatch({ type: "REQUEST_PERMISSION" });
    } else if (camera.status === "live") {
      dispatch({ type: "PERMISSION_GRANTED" });
      dispatch({ type: "CAMERA_READY" });
    } else if (camera.status === "failed" && camera.failure) {
      dispatch(
        isPermissionFailure(camera.failure)
          ? { type: "PERMISSION_FAILED", failure: camera.failure }
          : { type: "CAMERA_FAILED", failure: camera.failure },
      );
    }
  }, [batch.dispatch, camera.failure, camera.status, mode, single.dispatch]);

  const blocked = camera.status === "failed";

  // While calibration is running, capture every analysis frame's raw gate
  // values. lastMotion is the machine's own stability reading for that frame.
  useEffect(() => {
    if (calibration.calibrating) {
      calibration.record(single.analysis, single.context.lastMotion);
    }
  }, [calibration, single.context.lastMotion, single.analysis]);

  const guidance: Guidance = useMemo(() => {
    if (blocked && camera.failure) return CAMERA_GUIDANCE[camera.failure];
    if (camera.status !== "live") return STATUS_GUIDANCE.searching;
    if (context.rejections.length > 0) return guidanceFor(context.rejections);
    if (mode === "batch" && context.state === "CAPTURED") {
      return { en: "Batch captured. Remove all papers.", ur: "بیچ محفوظ ہو گیا۔ تمام پرچے ہٹائیں۔" };
    }
    return STATE_GUIDANCE[context.state] ?? STATUS_GUIDANCE.holdSteady;
  }, [blocked, camera.failure, camera.status, context.rejections, context.state, mode]);

  const queueCounts = queueSync.records.reduce<Record<string, number>>((counts, record) => {
    counts[record.status] = (counts[record.status] ?? 0) + 1;
    return counts;
  }, {});
  const pending = (queueCounts.PENDING_UPLOAD ?? 0) + (queueCounts.UPLOADING ?? 0) +
    (queueCounts.UPLOAD_FAILED ?? 0);
  const completed = (queueCounts.PROCESSED ?? 0) + (queueCounts.NEEDS_REVIEW ?? 0);

  return (
    <div className="scanner">
      <div className="viewport">
        {/* autoPlay + muted + playsInline are all required for an inline
            preview on iOS; dropping any one of them yields a black element. */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          data-state={camera.status}
          style={
            camera.status === "idle" || camera.status === "failed"
              ? { display: "none" }
              : undefined
          }
        />
        <Overlay
          video={videoRef}
          analysis={analysis}
          state={context.state}
          holdProgress={context.holdProgress}
          analysisWidth={THRESHOLDS.analysisWidth}
          debug={debug}
        />

        <div className="topbar">
          <Link href={sessionId ? `/sessions/${sessionId}` : "/sessions"}>← Samajh</Link>
          <div className="mode-switch" aria-label="Scanner mode">
            <button
              type="button"
              className={mode === "single" ? "active" : ""}
              onClick={() => setMode("single")}
            >
              {language === "ur" ? "ایک پرچہ" : "Single"}
            </button>
            <button
              type="button"
              className={mode === "batch" ? "active" : ""}
              onClick={() => setMode("batch")}
            >
              {language === "ur" ? "بیچ ۲–۵" : "Batch 2–5"}
            </button>
          </div>
          <span className="topbar-right">
            <span
              className={`hydrated-badge ${hydrated ? "hydrated" : "not-hydrated"}`}
              title="build ID + hydration state — HYDRATED means React mounted and click handlers are live"
            >
              {hydrated ? "HYDRATED" : "SSR-ONLY"} · {buildId ?? "?"}
            </span>
            {camera.track ? `${camera.track.width}×${camera.track.height}` : ""}
            {camera.status === "live" && camera.canSwitch ? (
              <button className="ghost" onClick={() => void camera.switchCamera()}>
                switch
              </button>
            ) : null}
            <button className="ghost" onClick={() => setDebug((on) => !on)}>
              {debug ? "hide debug" : "debug"}
            </button>
            {camera.status === "live" ? (
              <button
                className="ghost"
                onClick={() => {
                  registerDebug("SCANNER_CALIBRATE");
                  calibration.calibrating ? calibration.stop() : calibration.start();
                }}
                title="Record ~4 s of gate values and print recommended threshold ranges"
              >
                {calibration.calibrating ? "stop calib" : "calibrate"}
              </button>
            ) : null}
          </span>
        </div>

        {sessionId === null ? <div className="scanner-session-picker"><label>{language === "ur" ? "کلاس سیشن منتخب کریں" : "Choose a classroom session"}<select defaultValue="" onChange={(event) => { const next = Number(event.target.value); if (next > 0) { setSessionId(next); window.history.replaceState(null, "", `/scan?session=${next}&mode=${mode}`); } }}><option value="" disabled>{language === "ur" ? "سیشن…" : "Session…"}</option>{availableSessions.map((row) => <option key={row.id} value={row.id}>{row.class_name ?? `Session ${row.id}`}</option>)}</select></label><Link href="/sessions">{language === "ur" ? "نیا سیشن بنائیں" : "Create a session"}</Link></div> : null}

        {debug && camera.status === "live" && mode === "single" ? (
          <DebugOverlay
            context={single.context}
            analysis={single.analysis}
            stats={single.stats}
            thresholds={THRESHOLDS}
            queued={queued}
            template={template}
            guidance={guidance}
          />
        ) : null}

        {calibration.summary ? (
          <div className="debug" style={{ top: "14rem" }}>
            {formatCalibration(calibration.summary)}
          </div>
        ) : null}

        {queueSync.records.length > 0 ? (
          <div className="queue queue-progress" aria-live="polite">
            <div><strong>{completed}/{queueSync.records.length}</strong> {language === "ur" ? "مکمل" : "complete"}</div>
            <div>{queueSync.online ? (language === "ur" ? "آن لائن" : "Online") : (language === "ur" ? "آف لائن — تصاویر محفوظ ہیں" : "Offline — images are safe")}</div>
            <div>
              {pending} upload · {queueCounts.RECEIVED ?? 0} received · {queueCounts.PROCESSING ?? 0} AI
            </div>
            {queueSync.records.filter((record) =>
              record.status === "UPLOAD_FAILED" || record.status === "PROCESSING_FAILED"
            ).slice(0, 2).map((record) => (
              <button key={record.id} type="button" onClick={() => void queueSync.retry(record.id)}>
                {language === "ur" ? "دوبارہ کوشش" : "Retry"} {record.status === "UPLOAD_FAILED" ? "upload" : "AI"}
              </button>
            ))}
            {queueSync.lastError ? <div className="queue-error">{queueSync.lastError}</div> : null}
          </div>
        ) : null}

        {sessionId === null && camera.status === "live" ? (
          <div className="session-warning">
            {language === "ur"
              ? "کلاس سیشن منتخب ہونے تک تصاویر فون پر محفوظ رہیں گی۔"
              : "Scans will stay on this phone until a class session is selected."}
          </div>
        ) : null}

        <CameraPanel
          status={camera.status}
          failure={camera.failure}
          log={camera.log}
          canSwitch={camera.canSwitch}
          showLog={showLog || debug}
          onStart={() => { registerDebug("SCANNER_ONSTART"); const v = videoRef.current; if (v) v.style.display = ""; void camera.start(); }}
          onRetry={() => void camera.retry()}
          onSwitch={() => void camera.switchCamera()}
          onToggleLog={() => setShowLog((on) => !on)}
        />
      </div>

      <div className="statusbar">
        <span className={`dot ${dotClass(context.state, blocked)}`} />
        <div className="lines">
          <div className={`primary ${language === "ur" ? "ur" : ""}`}>
            {language === "ur" ? guidance.ur : guidance.en}
          </div>
          <div className={`secondary ${language === "ur" ? "" : "ur"}`}>
            {language === "ur" ? guidance.en : guidance.ur}
          </div>
        </div>
        {camera.status === "live" ? (
          <>
            <button
              className="ghost"
              onClick={shutter}
              disabled={context.state !== "HOLD_STEADY"}
              aria-label="Capture now"
              title="Manual shutter — always available once every visible ticket passes"
            >
              {language === "ur" ? "تصویر لیں" : mode === "batch" ? "Capture batch" : "Shutter"}
            </button>
            <div className="counter">
              <b>{context.capturedCount}</b>
              <span>{language === "ur" ? "سکین شدہ" : mode === "batch" ? "tickets scanned" : "scanned"}</span>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
