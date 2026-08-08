"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_CALIBRATION_MS,
  collectCalibrationSample,
  summarizeCalibration,
  type AnalyzeResult,
  type CalibrationSample,
  type CalibrationSummary,
} from "@samajh/scanner-core";

/**
 * Live calibration recorder.
 *
 * Records the raw value behind every scanner gate for a few seconds of real
 * camera time, then summarises them into recommended threshold ranges — the
 * display-only half of the tuning loop. Nothing here changes a threshold.
 */

export function useCalibration() {
  const [calibrating, setCalibrating] = useState(false);
  const [summary, setSummary] = useState<CalibrationSummary | null>(null);
  const samplesRef = useRef<CalibrationSample[]>([]);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCalibrating(false);
    setSummary(summarizeCalibration(samplesRef.current));
  }, []);

  const start = useCallback(() => {
    samplesRef.current = [];
    startedAtRef.current = performance.now();
    setSummary(null);
    setCalibrating(true);
    timerRef.current = setTimeout(stop, DEFAULT_CALIBRATION_MS);
  }, [stop]);

  const record = useCallback(
    (analysis: AnalyzeResult | null, motion: number | null) => {
      if (!calibrating || !analysis) return;
      samplesRef.current.push(
        collectCalibrationSample(analysis, motion, performance.now() - startedAtRef.current),
      );
    },
    [calibrating],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return { calibrating, record, start, stop, summary };
}

/** Renders a summary into the multi-line "printed" form shown to the teacher. */
export function formatCalibration(summary: CalibrationSummary): string {
  const lines = [
    `calibration · ${summary.seconds}s · ${summary.samples} frames · ${summary.framed} framed`,
  ];
  for (const metric of Object.keys(summary.stats).sort()) {
    const s = summary.stats[metric];
    if (!s) continue;
    lines.push(
      `${metric.padEnd(24)} n=${String(s.n).padEnd(3)} min=${s.min.toFixed(3)} mean=${s.mean.toFixed(3)} max=${s.max.toFixed(3)}`,
    );
  }
  lines.push("");
  lines.push("recommended thresholds:");
  if (summary.recommendations.length === 0) {
    lines.push("  (no frames recorded)");
  } else {
    for (const r of summary.recommendations) {
      const value = r.suggested === null ? "—" : r.suggested.toFixed(3);
      lines.push(
        `  ${r.threshold.padEnd(26)} observed ${r.observedMin.toFixed(3)}-${r.observedMax.toFixed(3)} → ${value}  ${r.note}`,
      );
    }
  }
  return lines.join("\n");
}
