/** Deterministic inverse-mapped perspective correction used by batch tests. */

import type { TicketTemplate } from "@samajh/ticket-templates";
import { applyHomography } from "./geometry";
import { bilinear, createGray } from "./gray";
import type { Gray, Homography } from "./types";

export function rectifyTicketGray(
  source: Gray,
  templateToSource: Homography,
  template: TicketTemplate,
  outputWidth = 500,
): Gray {
  const outputHeight = Math.round(
    outputWidth * (template.normalized_height / template.normalized_width),
  );
  const output = createGray(outputWidth, outputHeight, 255);
  for (let y = 0; y < outputHeight; y += 1) {
    const v = ((y + 0.5) / outputHeight) * template.normalized_height;
    for (let x = 0; x < outputWidth; x += 1) {
      const u = ((x + 0.5) / outputWidth) * template.normalized_width;
      const point = applyHomography(templateToSource, { x: u, y: v });
      if (
        point.x >= 0 && point.y >= 0 &&
        point.x < source.width - 1 && point.y < source.height - 1
      ) {
        output.data[y * outputWidth + x] = bilinear(source, point.x, point.y);
      }
    }
  }
  return output;
}
