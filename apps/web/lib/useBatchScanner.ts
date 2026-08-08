"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  CaptureQueue,
  DEFAULT_THRESHOLDS,
  DuplicateRegistry,
  analyzeBatchFrame,
  hammingDistance,
  initialBatchContext,
  perceptualHash,
  reduceBatch,
  scaleHomography,
  type BatchAnalysis,
  type BatchScannerEvent,
  type ScannerThresholds,
} from "@samajh/scanner-core";
import { getTemplate, type TicketTemplate } from "@samajh/ticket-templates";

import { compressCapture } from "./encode";
import {
  createGrabber,
  grabAnalysisFrame,
  grabCaptureFrame,
  rectifyTicketCanvas,
  videoReady,
} from "./frames";
import { decodeTicketId, qrDecodingAvailable } from "./qr";
import type { ScannerStats } from "./useScanner";

export interface UseBatchScannerOptions {
  video: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  templateId?: string;
  sessionId?: number | null;
  thresholds?: ScannerThresholds;
  trace?: boolean;
}

const CONFIRMATION_MS = 900;

export function useBatchScanner({
  video,
  active,
  templateId = "grade5-fractions-unlike-v1",
  sessionId = null,
  thresholds = DEFAULT_THRESHOLDS,
  trace = false,
}: UseBatchScannerOptions) {
  const template: TicketTemplate = useMemo(() => getTemplate(templateId), [templateId]);
  const [context, dispatch] = useReducer(
    (state: ReturnType<typeof initialBatchContext>, event: BatchScannerEvent) =>
      reduceBatch(state, event, thresholds),
    undefined,
    initialBatchContext,
  );
  const [analysis, setAnalysis] = useState<BatchAnalysis | null>(null);
  const [queued, setQueued] = useState<Record<string, number>>({});
  const [stats, setStats] = useState<ScannerStats>({
    analysisMs: 0, fps: 0, frames: 0, lastCaptureMs: null,
    lastCaptureBytes: null, duplicateDistance: null, qrAvailable: false,
  });
  const grabber = useRef(typeof document === "undefined" ? null : createGrabber());
  const analysisRef = useRef<BatchAnalysis | null>(null);
  const capturingRef = useRef(false);
  const queueRef = useRef<CaptureQueue | null>(null);
  const registryRef = useRef(new DuplicateRegistry(thresholds));

  const refreshQueueCounts = useCallback(async () => {
    if (queueRef.current) setQueued(await queueRef.current.countByStatus());
  }, []);

  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    const queue = new CaptureQueue();
    queueRef.current = queue;
    void (async () => {
      await queue.open();
      await queue.recoverInterrupted();
      for (const record of await queue.all()) {
        registryRef.current.remember({
          hash: record.hash, ticketId: record.ticketId, at: record.capturedAt,
        });
      }
      await refreshQueueCounts();
    })();
    return () => { queue.close(); queueRef.current = null; };
  }, [refreshQueueCounts]);

  useEffect(() => {
    if (!active) return;
    const element = video.current;
    const grab = grabber.current;
    if (!element || !grab) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frames = 0;
    let cost = 0;
    let windowStart = performance.now();
    const tick = () => {
      if (cancelled) return;
      const started = performance.now();
      if (videoReady(element)) {
        const gray = grabAnalysisFrame(element, grab, thresholds.analysisWidth);
        if (gray) {
          const result = analyzeBatchFrame(gray, template, thresholds, { trace });
          analysisRef.current = result;
          setAnalysis(result);
          dispatch({ type: "FRAME", analysis: result, at: performance.now() });
          frames += 1;
          cost += result.elapsedMs;
          const elapsed = performance.now() - windowStart;
          if (elapsed >= 1000) {
            setStats((previous) => ({
              ...previous,
              analysisMs: cost / frames,
              fps: (frames * 1000) / elapsed,
              frames: previous.frames + frames,
            }));
            frames = 0; cost = 0; windowStart = performance.now();
          }
        }
      }
      timer = setTimeout(tick, Math.max(16, thresholds.analysisIntervalMs - (performance.now() - started)));
    };
    tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [active, template, thresholds, trace, video]);

  useEffect(() => {
    if (context.state !== "CAPTURING" || capturingRef.current) return;
    const element = video.current;
    const grab = grabber.current;
    const analysed = analysisRef.current;
    if (!element || !grab || !analysed?.acceptable) {
      dispatch({ type: "CAPTURE_FAILED", error: "The batch changed before capture.", at: Date.now() });
      return;
    }
    capturingRef.current = true;
    const started = performance.now();
    void (async () => {
      try {
        const frame = grabCaptureFrame(element, grab, thresholds.captureLongEdge, thresholds.analysisWidth);
        if (!frame) throw new Error("Could not read a frame from the camera.");
        dispatch({ type: "FRAME_GRABBED", at: Date.now() });

        const candidates = await Promise.all(analysed.perTicket.map(async (item) => {
          const homography = scaleHomography(item.ticket.homography, frame.scaleX, frame.scaleY);
          const hash = perceptualHash(frame.gray, homography, template.qr);
          const corrected = rectifyTicketCanvas(frame.canvas, homography, template);
          const ticketId = await decodeTicketId(corrected);
          const verdict = registryRef.current.check({ hash, ticketId, at: Date.now() });
          return { item, hash, ticketId, corrected, verdict };
        }));

        const repeatedInsideBatch = candidates.some((candidate, index) =>
          candidates.slice(index + 1).some((other) =>
            (candidate.ticketId !== null && candidate.ticketId === other.ticketId) ||
            hammingDistance(candidate.hash, other.hash) <= thresholds.duplicateHammingMax,
          ),
        );
        const duplicate = candidates.find((candidate) => candidate.verdict.duplicate);
        if (duplicate || repeatedInsideBatch) {
          setStats((previous) => ({
            ...previous,
            duplicateDistance: duplicate?.verdict.distance ?? 0,
          }));
          dispatch({ type: "CAPTURE_DUPLICATE", at: Date.now() });
          return;
        }

        const encodedTickets = await Promise.all(
          candidates.map((candidate) =>
            compressCapture(candidate.corrected, thresholds.maxUploadBytes, thresholds.captureLongEdge),
          ),
        );
        const original = await compressCapture(
          frame.canvas,
          thresholds.maxUploadBytes * 5,
          thresholds.captureLongEdge,
        );
        const queue = queueRef.current;
        if (!queue) throw new Error("Offline storage is unavailable in this browser.");
        const batch = await queue.saveBatchOriginal({
          capturedAt: Date.now(), blob: original.blob, byteSize: original.blob.size,
          width: original.width, height: original.height, ticketCount: candidates.length,
        });
        const records = await Promise.all(candidates.map((candidate, index) => {
          const encoded = encodedTickets[index]!;
          return queue.enqueue({
            sessionId, capturedAt: Date.now() + index, blob: encoded.blob,
            byteSize: encoded.blob.size, width: encoded.width, height: encoded.height,
            hash: candidate.hash, ticketId: candidate.ticketId, sourceBatchId: batch.id,
            quality: {
              blurVariance: Math.round(candidate.item.blur.variance),
              meanLuma: Math.round(candidate.item.brightness.meanLuma),
              clippedFraction: Number(candidate.item.brightness.clippedFraction.toFixed(4)),
              frameFraction: Number(candidate.item.ticket.frameFraction.toFixed(4)),
              skewDeg: Number(candidate.item.ticket.perspective.maxCornerDeviationDeg.toFixed(2)),
              qrContrast: Number(candidate.item.ticket.qrContrast.toFixed(3)),
            },
          });
        }));
        candidates.forEach((candidate) => registryRef.current.remember({
          hash: candidate.hash, ticketId: candidate.ticketId, at: Date.now(),
        }));
        await refreshQueueCounts();
        setStats((previous) => ({
          ...previous,
          lastCaptureMs: performance.now() - started,
          lastCaptureBytes: encodedTickets.reduce((sum, item) => sum + item.blob.size, 0),
        }));
        dispatch({
          type: "CAPTURE_SUCCEEDED",
          captures: records.map((record) => ({
            id: record.id, hash: record.hash, ticketId: record.ticketId, byteSize: record.byteSize,
          })),
          at: Date.now(),
        });
      } catch (error) {
        dispatch({
          type: "CAPTURE_FAILED",
          error: error instanceof Error ? error.message : "Batch capture failed.",
          at: Date.now(),
        });
      } finally {
        capturingRef.current = false;
      }
    })();
  }, [context.state, refreshQueueCounts, sessionId, template, thresholds, video]);

  useEffect(() => {
    if (context.state !== "CAPTURED") return;
    const timer = setTimeout(() => dispatch({ type: "CONFIRMATION_ELAPSED" }), CONFIRMATION_MS);
    return () => clearTimeout(timer);
  }, [context.state]);

  useEffect(() => {
    setStats((previous) => ({ ...previous, qrAvailable: qrDecodingAvailable() }));
  }, []);

  const shutter = useCallback(() => dispatch({ type: "SHUTTER", at: Date.now() }), []);
  const reset = useCallback(() => { registryRef.current.clear(); dispatch({ type: "RESET" }); }, []);
  return { context, dispatch, analysis, stats, queued, shutter, reset, template };
}
