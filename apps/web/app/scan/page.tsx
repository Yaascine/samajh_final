import { readFileSync } from "node:fs";
import path from "node:path";

import { Scanner } from "./Scanner";

export const metadata = { title: "Samajh — Scan" };

/**
 * The build ID proves which artifact is serving, and that it is a production
 * build (`next start`), not `next dev`. The scanner page itself is statically
 * prerendered; the ID is read at build time from `.next/BUILD_ID`, so the badge
 * always matches the bundle in `.next/static/<ID>/`.
 */
function readBuildId(): string {
  try {
    return readFileSync(
      path.join(process.cwd(), ".next", "BUILD_ID"),
      "utf8",
    ).trim();
  } catch {
    return "unknown";
  }
}

export default function ScanPage() {
  return <Scanner buildId={readBuildId()} />;
}
