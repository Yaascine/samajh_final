"use client";

/**
 * Shared debug register — written to by any module in the camera startup
 * path, rendered inside the CameraPanel. Zero dependencies.
 */

let _debugEl: HTMLDivElement | null = null;

export function attachDebugElement(el: HTMLDivElement | null): void {
  _debugEl = el;
}

export function registerDebug(line: string, bad?: boolean): void {
  const el = _debugEl;
  if (!el) return;
  const entry = document.createElement("div");
  entry.textContent = `[${Math.round(performance.now())}ms] ${line}`;
  entry.style.color = bad ? "var(--bad, #f87171)" : "var(--ok, #34d399)";
  entry.style.fontFamily = "ui-monospace, SFMono-Regular, monospace";
  entry.style.fontSize = "0.68rem";
  entry.style.lineHeight = "1.5";
  el.appendChild(entry);
  el.scrollTop = el.scrollHeight;
}