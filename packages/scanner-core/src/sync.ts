/** Queue-to-backend orchestration with injectable transport for deterministic tests. */

import { CaptureQueue, type QueuedCapture, type QueueStatus } from "./queue";

export interface UploadReceipt {
  remoteTicketId: number;
  processingStatus: "received" | "processing" | "processed" | "needs_review" | "failed";
}

export interface QueueTransport {
  upload(record: QueuedCapture): Promise<UploadReceipt>;
  process(remoteTicketId: number): Promise<UploadReceipt>;
  status(remoteTicketId: number): Promise<UploadReceipt>;
}

export interface QueueCycleResult {
  uploaded: number;
  processed: number;
  failed: number;
  reconciled: number;
}

function terminal(status: UploadReceipt["processingStatus"]): QueueStatus | null {
  if (status === "processed") return "PROCESSED";
  if (status === "needs_review") return "NEEDS_REVIEW";
  return null;
}

async function applyRemoteState(
  queue: CaptureQueue,
  record: QueuedCapture,
  receipt: UploadReceipt,
): Promise<boolean> {
  const destination = terminal(receipt.processingStatus);
  let current = (await queue.get(record.id))!;
  if (!destination) {
    if (receipt.processingStatus === "received" && current.status === "PROCESSING") {
      await queue.markProcessingFailed(current.id, "Interrupted before AI processing started.");
    } else if (receipt.processingStatus === "failed") {
      if (current.status === "RECEIVED") current = await queue.transition(current.id, "PROCESSING");
      if (current.status === "PROCESSING") await queue.markProcessingFailed(current.id, "Server processing failed.");
    }
    return false;
  }
  if (current.status === "RECEIVED") current = await queue.transition(current.id, "PROCESSING");
  if (current.status === "PROCESSING_FAILED") current = await queue.retryProcessing(current.id);
  if (current.status === "PROCESSING") {
    await queue.transition(current.id, destination, { lastError: null, nextAttemptAt: null });
    return true;
  }
  return current.status === destination;
}

export async function reconcileQueue(
  queue: CaptureQueue,
  transport: QueueTransport,
): Promise<number> {
  let reconciled = 0;
  for (const record of await queue.all()) {
    if (record.remoteTicketId === null) continue;
    if (!["RECEIVED", "PROCESSING", "PROCESSING_FAILED"].includes(record.status)) continue;
    try {
      const receipt = await transport.status(record.remoteTicketId);
      if (await applyRemoteState(queue, record, receipt)) reconciled += 1;
    } catch {
      // Best-effort polling never discards or rewrites the durable image.
    }
  }
  return reconciled;
}

export async function runQueueCycle(
  queue: CaptureQueue,
  transport: QueueTransport,
  options: { uploadConcurrency?: number; now?: number } = {},
): Promise<QueueCycleResult> {
  const now = options.now ?? Date.now();
  const result: QueueCycleResult = { uploaded: 0, processed: 0, failed: 0, reconciled: 0 };
  await queue.requeueDueFailures(now);
  result.reconciled = await reconcileQueue(queue, transport);

  const claims: QueuedCapture[] = [];
  const concurrency = Math.max(1, Math.min(5, options.uploadConcurrency ?? 2));
  for (let i = 0; i < concurrency; i += 1) {
    const claimed = await queue.claimNext(now);
    if (!claimed) break;
    claims.push(claimed);
  }
  await Promise.all(claims.map(async (record) => {
    try {
      const receipt = await transport.upload(record);
      await queue.transition(record.id, "RECEIVED", {
        remoteTicketId: receipt.remoteTicketId,
        lastError: null,
        nextAttemptAt: now,
      });
      result.uploaded += 1;
      await applyRemoteState(queue, (await queue.get(record.id))!, receipt);
    } catch (error) {
      await queue.markFailed(record.id, error instanceof Error ? error.message : "Upload failed");
      result.failed += 1;
    }
  }));

  // One AI request by default. Uploads and scanning continue around it.
  const processing = await queue.claimNextForProcessing(now);
  if (processing?.remoteTicketId !== null && processing?.remoteTicketId !== undefined) {
    try {
      const receipt = await transport.process(processing.remoteTicketId);
      const destination = terminal(receipt.processingStatus);
      if (!destination) throw new Error(`Unexpected processing state: ${receipt.processingStatus}`);
      await queue.transition(processing.id, destination, { lastError: null, nextAttemptAt: null });
      result.processed += 1;
    } catch (error) {
      await queue.markProcessingFailed(
        processing.id,
        error instanceof Error ? error.message : "Processing failed",
      );
      result.failed += 1;
    }
  }
  return result;
}
