"use client";

import { useEffect, useRef } from "react";
import type { AnalyzeResult, BatchAnalysis, ScannerState } from "@samajh/scanner-core";

/**
 * The viewfinder overlay: the detected ticket outline and the hold-steady ring.
 *
 * Drawn in analysis-frame coordinates and scaled to wherever the letterboxed
 * video actually lands on screen, so the outline sits on the paper rather than
 * near it.
 */

export interface OverlayProps {
  video: React.RefObject<HTMLVideoElement | null>;
  analysis: AnalyzeResult | BatchAnalysis | null;
  state: ScannerState;
  holdProgress: number;
  analysisWidth: number;
  /**
   * Draw every quad that reached corner verification: green for the one that
   * was accepted, red for each that was refused, labelled with the rule that
   * refused it. Exactly one green outline is the success condition.
   */
  debug?: boolean;
}

/** Quads worth drawing: the ones that already look like a ticket. */
const NEAR_MISS = new Set(["marker-size", "overlap", "orientation"]);

const COLOURS: Partial<Record<ScannerState, string>> = {
  PAPERS_DETECTED: "#fbbf24",
  CHECKING_QUALITY: "#fbbf24",
  HOLD_STEADY: "#38bdf8",
  CAPTURING: "#34d399",
  PROCESSING_CAPTURE: "#34d399",
  CAPTURED: "#34d399",
  WAITING_FOR_REMOVAL: "#8fa3b8",
};

export function Overlay({
  video,
  analysis,
  state,
  holdProgress,
  analysisWidth,
  debug = false,
}: OverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const element = video.current;
    if (!canvas || !element || element.videoWidth === 0) return;

    const box = element.getBoundingClientRect();
    // `object-fit: contain` letterboxes the stream; the overlay has to land on
    // the visible content rect, not on the element.
    const fit = Math.min(box.width / element.videoWidth, box.height / element.videoHeight);
    const shownWidth = element.videoWidth * fit;
    const shownHeight = element.videoHeight * fit;
    const offsetX = (box.width - shownWidth) / 2;
    const offsetY = (box.height - shownHeight) / 2;

    const dpr = window.devicePixelRatio || 1;
    canvas.style.left = `${offsetX}px`;
    canvas.style.top = `${offsetY}px`;
    canvas.style.width = `${shownWidth}px`;
    canvas.style.height = `${shownHeight}px`;
    canvas.width = Math.round(shownWidth * dpr);
    canvas.height = Math.round(shownHeight * dpr);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const analysisHeight = (element.videoHeight / element.videoWidth) * analysisWidth;
    const scale = ((shownWidth / analysisWidth) * dpr) || 1;
    const scaleY = ((shownHeight / analysisHeight) * dpr) || 1;

    const project = (p: { x: number; y: number }) => ({ x: p.x * scale, y: p.y * scaleY });
    const outline = (
      corners: readonly { x: number; y: number }[],
      stroke: string,
      width: number,
    ) => {
      const pts = corners.map(project);
      ctx.lineWidth = width * dpr;
      ctx.strokeStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i]!.x, pts[i]!.y);
      ctx.closePath();
      ctx.stroke();
      return pts;
    };

    // Connected components underneath everything else: every one gets its own
    // id so a number in the panel can be found on the page.
    const trace = analysis?.detection.trace;
    if (debug && trace) {
      ctx.font = `${9 * dpr}px ui-monospace, monospace`;
      for (const c of trace.components) {
        const tl = project({ x: c.minX, y: c.minY });
        const w = c.width * scale;
        const h = c.height * scaleY;
        // Magenta and thick for a component that looks like the printed border
        // with the corner markers merged into it; green for one the marker
        // filters accepted; dim grey for everything they refused.
        const fused = c.looksFused;
        ctx.strokeStyle = fused
          ? "#e879f9"
          : c.verdict === "accepted"
            ? "#22c55e99"
            : "#94a3b855";
        ctx.lineWidth = (fused ? 2.5 : 1) * dpr;
        ctx.strokeRect(tl.x, tl.y, w, h);
        if (fused || c.verdict === "accepted" || w * h > 400) {
          ctx.fillStyle = fused ? "#e879f9" : "#cbd5e1";
          ctx.fillText(`${c.id}`, tl.x + 2 * dpr, tl.y + 10 * dpr);
        }
      }
    }

    // Rejected candidate quads next, so the accepted quad draws over them.
    if (debug && trace) {
      ctx.font = `${11 * dpr}px ui-monospace, monospace`;
      for (const quad of trace.quads) {
        if (quad.rule === "accepted" || !NEAR_MISS.has(quad.rule)) continue;
        const pts = outline(quad.corners, "#f87171cc", 1.5);
        ctx.fillStyle = "#f87171";
        ctx.fillText(
          `#${quad.id} ${quad.rule}`,
          pts[0]!.x + 3 * dpr,
          pts[0]!.y - 3 * dpr,
        );
        // Mark the corner that failed, so a bad blob is visible, not inferred.
        if (quad.failedCorner >= 0) {
          const bad = pts[quad.failedCorner]!;
          ctx.beginPath();
          ctx.arc(bad.x, bad.y, 6 * dpr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      for (const quad of trace.quads) {
        if (quad.rule !== "accepted") continue;
        outline(quad.corners, "#22c55e", 3);
      }
    }

    const tickets = analysis?.tickets ?? [];
    if (tickets.length === 0) return;

    const colour = COLOURS[state] ?? "#8fa3b8";
    for (const [index, ticket] of tickets.entries()) {
      const points = ticket.quad.map((p) => ({ x: p.x * scale, y: p.y * scaleY }));
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = colour;
      ctx.fillStyle = `${colour}1f`;
      ctx.beginPath();
      ctx.moveTo(points[0]!.x, points[0]!.y);
      for (let i = 1; i < 4; i += 1) ctx.lineTo(points[i]!.x, points[i]!.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(points[0]!.x, points[0]!.y, 5 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `${14 * dpr}px system-ui`;
      ctx.fillText(`${index + 1}`, points[0]!.x + 8 * dpr, points[0]!.y + 4 * dpr);

      if (holdProgress <= 0 || holdProgress >= 1) continue;
      const centre = {
        x: points.reduce((sum, p) => sum + p.x, 0) / 4,
        y: points.reduce((sum, p) => sum + p.y, 0) / 4,
      };
      const radius = 34 * dpr;
      ctx.lineWidth = 6 * dpr;
      ctx.strokeStyle = "#ffffff33";
      ctx.beginPath();
      ctx.arc(centre.x, centre.y, radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = "#38bdf8";
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(
        centre.x,
        centre.y,
        radius,
        -Math.PI / 2,
        -Math.PI / 2 + holdProgress * Math.PI * 2,
      );
      ctx.stroke();
    }
  }, [analysis, analysisWidth, debug, holdProgress, state, video]);

  return <canvas ref={canvasRef} className="overlay" />;
}
