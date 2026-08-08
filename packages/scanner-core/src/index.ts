/**
 * @samajh/scanner-core — the scanner's brain, with no camera attached.
 *
 * Detection, quality gating, the capture state machine, duplicate suppression
 * and the offline queue all live here as pure modules. The React layer in
 * `apps/web` owns the camera, the canvases and the pixels; it owns no
 * decisions.
 */

export * from "./types";
export * from "./thresholds";
export * from "./feedback";
export * from "./permissions";
export * from "./camera";
export * from "./geometry";
export * from "./gray";
export * from "./binarize";
export * from "./blobs";
export * from "./markers";
export * from "./detect";
export * from "./blur";
export * from "./brightness";
export * from "./analyze";
export * from "./batch";
export * from "./batch-machine";
export * from "./warp";
export * from "./calibration";
export * from "./machine";
export * from "./dedupe";
export * from "./encode";
export * from "./queue";
export * from "./sync";
