"use client";

import {
  templateMarkerAspect,
  type AnalyzeResult,
  type Guidance,
  type ScannerContext,
  type ScannerThresholds,
} from "@samajh/scanner-core";
import type { TicketTemplate } from "@samajh/ticket-templates";

import type { ScannerStats } from "@/lib/useScanner";

/**
 * Development calibration panel.
 *
 * Off by default and never shown in teacher mode, per `SAMAJH_DEBUG` in
 * .env.example. Its purpose is calibration: every threshold in
 * `scanner-core/thresholds.ts` is here as a measured value beside the limit it
 * is being judged against, so tuning against a real classroom is reading
 * numbers rather than guessing at them.
 */

export interface DebugOverlayProps {
  context: ScannerContext;
  analysis: AnalyzeResult | null;
  stats: ScannerStats;
  thresholds: ScannerThresholds;
  queued: Record<string, number>;
  template: TicketTemplate;
  guidance: Guidance;
}

const CORNER_NAMES = ["tl", "tr", "br", "bl"];

/** Quads that got as far as being checked for real corner markers. */
const NEAR_MISS = new Set(["marker-size", "overlap", "orientation", "accepted"]);

function tally(rules: readonly string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const rule of rules) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function fmt(value: number): string {
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(3);
}

function Row({
  label,
  value,
  limit,
  ok,
}: {
  label: string;
  value: string;
  limit?: string;
  ok?: boolean;
}) {
  const colour = ok === undefined ? undefined : ok ? "#34d399" : "#f87171";
  return (
    <div>
      <span className="k">{label.padEnd(11)}</span>
      <span style={{ color: colour }}>{value}</span>
      {limit ? <span className="k"> / {limit}</span> : null}
    </div>
  );
}

export function DebugOverlay({
  context,
  analysis,
  stats,
  thresholds,
  queued,
  template,
  guidance,
}: DebugOverlayProps) {
  const ticket = analysis?.ticket ?? null;
  const blur = analysis?.blur ?? null;
  const brightness = analysis?.brightness ?? null;
  const trace = analysis?.detection.trace ?? null;
  const preCap = analysis?.detection.preCapCandidateCount ?? 0;

  // The quads worth reading on a phone screen: the ones that already looked
  // like a ticket, plus whatever was accepted. Everything else is combinatorial
  // noise and is reported as a count above.
  const nearMisses = (trace?.quads ?? [])
    .filter((q) => NEAR_MISS.has(q.rule))
    .slice(0, 6);

  const fused = (trace?.components ?? []).filter((c) => c.looksFused);
  // Largest bounding boxes first: a fused border is page-sized, so if fusion is
  // happening at all it is at the top of this list.
  const biggest = [...(trace?.components ?? [])]
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, 10);
  const expectedAspect = templateMarkerAspect(template);
  const aspectLo = expectedAspect * (1 - thresholds.aspectTolerance);
  const aspectHi = expectedAspect * (1 + thresholds.aspectTolerance);

  return (
    <div className="debug">
      <Row label="state" value={context.state} />
      <Row
        label="fps"
        value={`${stats.fps.toFixed(1)}`}
        limit={`${(1000 / thresholds.analysisIntervalMs).toFixed(1)}`}
      />
      <Row
        label="analysis"
        value={`${stats.analysisMs.toFixed(1)}ms`}
        limit={`${thresholds.analysisIntervalMs}ms`}
        ok={stats.analysisMs < thresholds.analysisIntervalMs}
      />
      <Row
        label="corners"
        value={`${analysis?.detection.cornerCount ?? 0}`}
        limit="4"
        ok={(analysis?.detection.cornerCount ?? 0) === 4}
      />
      <Row
        label="markers"
        value={`${analysis?.markerCount ?? 0}`}
        limit="loose pre-filter"
      />
      {/* Pre-cap vs cap is the one number that says whether the four printed
          corners were ever offered to the quad search. Once these are equal the
          list is truncated, and a corner marker can be silently discarded in
          favour of a smaller, squarer interior box. */}
      <Row
        label="pre-cap"
        value={`${preCap}`}
        limit={`${thresholds.maxMarkerCandidates}`}
        ok={preCap < thresholds.maxMarkerCandidates}
      />
      <Row label="blobs" value={`${trace?.blobCount ?? 0}`} />
      <Row label="tickets" value={`${analysis?.tickets.length ?? 0}`} />
      <Row
        label="quad rejects"
        value={`${analysis?.detection.rejectedQuads.length ?? 0}`}
      />
      <Row label="ink" value={`${analysis?.detection.inkThreshold ?? 0}`} />

      {trace ? (
        <>
          {/* The direct answer to "have the corner markers merged into the
              printed page border?". A page-sized thin outline that owns the
              four places a marker should be is fusion; nothing else is. */}
          <Row
            label="fused"
            value={`${fused.length}`}
            limit="0"
            ok={fused.length === 0}
          />

          <div className="k" style={{ marginTop: "0.4rem" }}>
            — components ({trace.components.length}) —
          </div>
          <div className="k">id  wxh     fill  own  solidity        verdict</div>
          {biggest.map((c) => (
            <div
              key={c.id}
              style={{
                fontSize: "0.85em",
                color: c.looksFused
                  ? "#e879f9"
                  : c.verdict === "accepted"
                    ? "#34d399"
                    : undefined,
              }}
            >
              {`${String(c.id).padEnd(3)} ${`${c.width}x${c.height}`.padEnd(8)}`}
              {`${c.fill.toFixed(2)}  ${c.cornersOwned}   `}
              {`[${c.cornerSolidity.map((s) => s.toFixed(1)).join(" ")}] `}
              {c.verdict}
              {c.touchesFrameBorder ? " edge" : ""}
            </div>
          ))}

          <div className="k" style={{ marginTop: "0.4rem" }}>
            — blob rejects ({trace.blobRejects.length} of {trace.blobCount}) —
          </div>
          {tally(trace.blobRejects.map((r) => r.rule)).map(([rule, count]) => (
            <Row key={rule} label={rule} value={`${count}`} />
          ))}

          <div className="k" style={{ marginTop: "0.4rem" }}>
            — quads ({trace.combinations} combos, {trace.notConvex} not convex) —
          </div>
          {tally(trace.quads.map((q) => q.rule)).map(([rule, count]) => (
            <Row
              key={rule}
              label={rule}
              value={`${count}`}
              ok={rule === "accepted" ? true : undefined}
            />
          ))}

          {/* The near misses, worst-measured-value last: whichever rule is
              killing a real ticket shows up here with its own number beside
              the bound it failed. */}
          {nearMisses.map((q) => (
            <div key={q.id} style={{ fontSize: "0.85em", opacity: 0.9 }}>
              <span className="k">#{q.id} </span>
              <span style={{ color: q.rule === "accepted" ? "#34d399" : "#f87171" }}>
                {q.rule}
              </span>
              <span className="k">
                {" "}
                m={fmt(q.measured)}/{q.expected} ids=[{q.markerIds.join(",")}]
              </span>
              <div className="k" style={{ paddingLeft: "1rem" }}>
                area={q.area.toFixed(0)} ff={q.frameFraction.toFixed(3)} ar=
                {q.aspect.toFixed(2)} skew={q.maxCornerDeviationDeg.toFixed(1)}° sym=
                {q.horizontalSymmetry.toFixed(2)}/{q.verticalSymmetry.toFixed(2)}
              </div>
              {q.areaMatches.length > 0 ? (
                <div className="k" style={{ paddingLeft: "1rem" }}>
                  size=[{q.areaMatches.map((m) => m.toFixed(2)).join(" ")}]
                  {q.failedCorner >= 0 ? ` bad=${CORNER_NAMES[q.failedCorner]}` : ""}
                </div>
              ) : null}
              <div className="k" style={{ paddingLeft: "1rem" }}>
                at {q.corners.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(" ")}
              </div>
            </div>
          ))}
        </>
      ) : null}

      {ticket ? (
        <>
          <Row
            label="fill"
            value={ticket.frameFraction.toFixed(3)}
            limit={`${thresholds.minFrameFraction.toFixed(2)}-${thresholds.maxFrameFraction.toFixed(2)}`}
            ok={
              ticket.frameFraction >= thresholds.minFrameFraction &&
              ticket.frameFraction <= thresholds.maxFrameFraction
            }
          />
          <Row
            label="aspect"
            value={ticket.perspective.aspect.toFixed(2)}
            limit={`${aspectLo.toFixed(2)}-${aspectHi.toFixed(2)}`}
            ok={
              ticket.perspective.aspect >= aspectLo && ticket.perspective.aspect <= aspectHi
            }
          />
          <Row
            label="skew"
            value={`${ticket.perspective.maxCornerDeviationDeg.toFixed(1)}°`}
            limit={`${thresholds.maxCornerDeviationDeg}°`}
            ok={ticket.perspective.maxCornerDeviationDeg <= thresholds.maxCornerDeviationDeg}
          />
          <Row
            label="symmetry"
            value={`${ticket.perspective.horizontalSymmetry.toFixed(2)}/${ticket.perspective.verticalSymmetry.toFixed(2)}`}
            limit={thresholds.minSideSymmetry.toFixed(2)}
            ok={
              Math.min(
                ticket.perspective.horizontalSymmetry,
                ticket.perspective.verticalSymmetry,
              ) >= thresholds.minSideSymmetry
            }
          />
          <Row
            label="qr"
            value={ticket.qrContrast.toFixed(3)}
            limit={thresholds.minQrContrast.toFixed(2)}
            ok={ticket.qrContrast >= thresholds.minQrContrast}
          />
          <Row label="orient" value={ticket.orientationConfidence.toFixed(2)} />
        </>
      ) : null}

      {blur ? (
        <Row
          label="laplacian"
          value={blur.variance.toFixed(0)}
          limit={`${thresholds.minLaplacianVariance}`}
          ok={blur.variance >= thresholds.minLaplacianVariance}
        />
      ) : null}

      {brightness ? (
        <>
          <Row
            label="luma"
            value={brightness.meanLuma.toFixed(0)}
            limit={`${thresholds.minMeanLuma}-${thresholds.maxMeanLuma}`}
            ok={
              brightness.meanLuma >= thresholds.minMeanLuma &&
              brightness.meanLuma <= thresholds.maxMeanLuma
            }
          />
          <Row
            label="clipped"
            value={brightness.clippedFraction.toFixed(3)}
            limit={thresholds.maxClippedFraction.toFixed(3)}
            ok={brightness.clippedFraction <= thresholds.maxClippedFraction}
          />
        </>
      ) : null}

      <Row
        label="hold"
        value={`${context.holdMs.toFixed(0)}ms`}
        limit={`${thresholds.holdSteadyMs}ms`}
      />
      <Row
        label="motion"
        value={context.lastMotion === null ? "—" : context.lastMotion.toFixed(4)}
        limit={`${thresholds.stabilityMotionFraction}`}
        ok={context.lastMotion !== null && context.lastMotion <= thresholds.stabilityMotionFraction}
      />
      <Row label="empty" value={`${context.emptyFrames}`} limit={`${thresholds.removalFramesRequired}`} />
      <Row label="rejects" value={context.rejections.join(",") || "—"} />
      <Row label="reason" value={guidance.en} />
      <Row label="captured" value={`${context.capturedCount} (${context.duplicateCount} dup)`} />
      {stats.duplicateDistance !== null ? (
        <Row
          label="dup dist"
          value={`${stats.duplicateDistance}`}
          limit={`${thresholds.duplicateHammingMax}`}
        />
      ) : null}
      {stats.lastCaptureBytes !== null ? (
        <Row
          label="last cap"
          value={`${(stats.lastCaptureBytes / 1024).toFixed(0)}KB in ${stats.lastCaptureMs?.toFixed(0)}ms`}
          limit={`${thresholds.maxUploadBytes / 1024}KB`}
          ok={stats.lastCaptureBytes <= thresholds.maxUploadBytes}
        />
      ) : null}
      <Row label="qr api" value={stats.qrAvailable ? "yes" : "no"} />
      <Row
        label="queue"
        value={
          Object.entries(queued)
            .map(([status, count]) => `${status.toLowerCase()}:${count}`)
            .join(" ") || "empty"
        }
      />
      {context.lastError ? <Row label="error" value={context.lastError} /> : null}
    </div>
  );
}
