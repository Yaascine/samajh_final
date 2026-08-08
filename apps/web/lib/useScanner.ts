"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  CaptureQueue,
  DEFAULT_THRESHOLDS,
  DuplicateRegistry,
  analyzeFrame,
  initialContext,
  perceptualHash,
  reduce,
  scaleHomography,
  type AnalyzeResult,
  type ScannerEvent,
  type ScannerThresholds,
} from "@samajh/scanner-core";
import { getTemplate, type TicketTemplate } from "@samajh/ticket-templates";

import { compressCapture } from "./encode";
import { createGrabber, grabAnalysisFrame, grabCaptureFrame, videoReady } from "./frames";
import { decodeTicketId } from "./qr";

export interface ScannerStats {
  /** Rolling mean analysis cost, milliseconds. */
  analysisMs: number;
  /** Frames analysed per second. */
  fps: number;
  frames: number;
  lastCaptureMs: number | null;
  lastCaptureBytes: number | null;
  duplicateDistance: number | null;
  qrAvailable: boolean;
}

export interface UseScannerOptions {
  video: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  templateId?: string;
  sessionId?: number | null;
  thresholds?: ScannerThresholds;
  /** Record why every blob and every quad was refused. Costs allocations. */
  trace?: boolean;
}

const CONFIRMATION_MS = 700;

export function useScanner({
  video,
  active,
  templateId = "grade5-fractions-unlike-v1",
  sessionId = null,
  thresholds = DEFAULT_THRESHOLDS,
  trace = false,
}: UseScannerOptions) {
  const template: TicketTemplate = useMemo(() => getTemplate(templateId), [templateId]);
  const [context, dispatch] = useReducer(
    (state: ReturnType<typeof initialContext>, event: ScannerEvent) =>
      reduce(state, event, thresholds),
    undefined,
    initialContext,
  );

  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null);
  const [queued, setQueued] = useState<Record<string, number>>({});
  const [stats, setStats] = useState<ScannerStats>({
    analysisMs: 0,
    fps: 0,
    frames: 0,
    lastCaptureMs: null,
    lastCaptureBytes: null,
    duplicateDistance: null,
    qrAvailable: false,
  });

  const grabber = useRef(typeof document === "undefined" ? null : createGrabber());
  const analysisRef = useRef<AnalyzeResult | null>(null);
  const stateRef = useRef(context.state);
  const capturingRef = useRef(false);
  const queueRef = useRef<CaptureQueue | null>(null);
  const registryRef = useRef(new DuplicateRegistry(thresholds));

  stateRef.current = context.state;

  const refreshQueueCounts = useCallback(async () => {
    const queue = queueRef.current;
    if (!queue) return;
    setQueued(await queue.countByStatus());
  }, []);

  // The queue is opened once and recovers anything a refresh interrupted, so a
  // capture stranded mid-upload rejoins the queue instead of disappearing.
  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    const queue = new CaptureQueue();
    queueRef.current = queue;
    void (async () => {
      await queue.open();
      await queue.recoverInterrupted();
      await refreshQueueCounts();
    })();
    return () => {
      queue.close();
      queueRef.current = null;
    };
  }, [refreshQueueCounts]);

  // --- analysis loop ----------------------------------------------------
  useEffect(() => {
    if (!active) return;
    const element = video.current;
    const grab = grabber.current;
    if (!element || !grab) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frames = 0;
    let costTotal = 0;
    let windowStart = performance.now();

    const tick = () => {
      if (cancelled) return;
      const startedAt = performance.now();

      if (videoReady(element)) {
        const gray = grabAnalysisFrame(element, grab, thresholds.analysisWidth);
        if (gray) {
          const result = analyzeFrame(gray, template, thresholds, { trace });
          analysisRef.current = result;
          setAnalysis(result);
          dispatch({ type: "FRAME", analysis: result, at: performance.now() });

          frames += 1;
          costTotal += result.elapsedMs;
          const elapsed = performance.now() - windowStart;
          if (elapsed >= 1000) {
            const meanCost = costTotal / frames;
            const fps = (frames * 1000) / elapsed;
            setStats((prev) => ({
              ...prev,
              analysisMs: meanCost,
              fps,
              frames: prev.frames + frames,
            }));
            frames = 0;
            costTotal = 0;
            windowStart = performance.now();
          }
        }
      }

      // Self-pacing: schedule from the end of the work, so a slow device
      // analyses less often rather than falling behind a fixed timer.
      const spent = performance.now() - startedAt;
      timer = setTimeout(tick, Math.max(16, thresholds.analysisIntervalMs - spent));
    };

    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [active, template, thresholds, trace, video]);

  // --- capture ----------------------------------------------------------
  useEffect(() => {
    if (context.state !== "CAPTURING" || capturingRef.current) return;

    const element = video.current;
    const grab = grabber.current;
    const analysed = analysisRef.current;
    if (!element || !grab || !analysed?.ticket) {
      dispatch({ type: "CAPTURE_FAILED", error: "Lost the ticket mid-capture.", at: Date.now() });
      return;
    }

    capturingRef.current = true;
    const startedAt = performance.now();

    void (async () => {
      try {
        const frame = grabCaptureFrame(
          element,
          grab,
          thresholds.captureLongEdge,
          thresholds.analysisWidth,
        );
        if (!frame) throw new Error("Could not read a frame from the camera.");
        dispatch({ type: "FRAME_GRABBED", at: Date.now() });

        // Hash on the capture, not the analysis frame: the printed code is
        // only resolvable at full resolution.
        const homography = scaleHomography(
          analysed.ticket!.homography,
          frame.scaleX,
          frame.scaleY,
        );
        const hash = perceptualHash(frame.gray, homography, template.qr);
        const ticketId = await decodeTicketId(frame.canvas);

        const verdict = registryRef.current.check({ hash, ticketId, at: Date.now() });
        setStats((prev) => ({ ...prev, duplicateDistance: verdict.distance }));
        if (verdict.duplicate) {
          dispatch({ type: "CAPTURE_DUPLICATE", at: Date.now() });
          return;
        }

        const encoded = await compressCapture(
          frame.canvas,
          thresholds.maxUploadBytes,
          thresholds.captureLongEdge,
        );

        const queue = queueRef.current;
        if (!queue) throw new Error("Offline storage is unavailable in this browser.");

        const record = await queue.enqueue({
          sessionId,
          capturedAt: Date.now(),
          blob: encoded.blob,
          byteSize: encoded.blob.size,
          width: encoded.width,
          height: encoded.height,
          hash,
          ticketId,
          quality: {
            blurVariance: Math.round(analysed.blur?.variance ?? 0),
            meanLuma: Math.round(analysed.brightness?.meanLuma ?? 0),
            clippedFraction: Number((analysed.brightness?.clippedFraction ?? 0).toFixed(4)),
            frameFraction: Number(analysed.ticket!.frameFraction.toFixed(4)),
            skewDeg: Number(analysed.ticket!.perspective.maxCornerDeviationDeg.toFixed(2)),
            qrContrast: Number(analysed.ticket!.qrContrast.toFixed(3)),
          },
        });

        // Remembered only after the image is safely stored, so a failed write
        // cannot suppress a re-scan of work that was never saved.
        registryRef.current.remember({ hash, ticketId, at: Date.now() });
        await refreshQueueCounts();

        setStats((prev) => ({
          ...prev,
          lastCaptureMs: performance.now() - startedAt,
          lastCaptureBytes: encoded.blob.size,
        }));
        dispatch({
          type: "CAPTURE_SUCCEEDED",
          capture: {
            id: record.id,
            hash,
            ticketId,
            byteSize: encoded.blob.size,
          },
          at: Date.now(),
        });
      } catch (error) {
        dispatch({
          type: "CAPTURE_FAILED",
          error: error instanceof Error ? error.message : "Capture failed.",
          at: Date.now(),
        });
      } finally {
        capturingRef.current = false;
      }
    })();
  }, [context.state, refreshQueueCounts, sessionId, template, thresholds, video]);

  // CAPTURED is a confirmation flash, then the removal gate takes over.
  useEffect(() => {
    if (context.state !== "CAPTURED") return;
    const timer = setTimeout(
      () => dispatch({ type: "CONFIRMATION_ELAPSED" }),
      CONFIRMATION_MS,
    );
    return () => clearTimeout(timer);
  }, [context.state]);

  useEffect(() => {
    setStats((prev) => ({
      ...prev,
      qrAvailable: typeof window !== "undefined" && "BarcodeDetector" in window,
    }));
  }, []);

  const shutter = useCallback(() => dispatch({ type: "SHUTTER", at: Date.now() }), []);
  const reset = useCallback(() => {
    registryRef.current.clear();
    dispatch({ type: "RESET" });
  }, []);

  return { context, dispatch, analysis, stats, queued, shutter, reset, template };
}
