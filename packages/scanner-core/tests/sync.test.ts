import "fake-indexeddb/auto";

import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";

import { CaptureQueue, type NewCapture } from "../src/queue";
import { runQueueCycle, type QueueTransport, type UploadReceipt } from "../src/sync";

let queue: CaptureQueue;

function capture(id: string): NewCapture {
  return {
    id,
    sessionId: 9,
    capturedAt: Date.now() - 1000,
    blob: new Blob([new Uint8Array(2048)], { type: "image/webp" }),
    byteSize: 2048,
    width: 720,
    height: 1018,
    hash: id.padEnd(16, "0").slice(0, 16),
    ticketId: null,
    quality: null,
  };
}

class FakeTransport implements QueueTransport {
  uploads = 0;
  processes = 0;
  failUploads = 0;
  failProcesses = 0;
  statuses = new Map<number, UploadReceipt["processingStatus"]>();

  async upload(record: Parameters<QueueTransport["upload"]>[0]): Promise<UploadReceipt> {
    this.uploads += 1;
    if (this.failUploads > 0) { this.failUploads -= 1; throw new Error("offline"); }
    const remoteTicketId = Number(record.id.replace(/\D/g, "")) || this.uploads;
    this.statuses.set(remoteTicketId, "received");
    return { remoteTicketId, processingStatus: "received" };
  }

  async process(remoteTicketId: number): Promise<UploadReceipt> {
    this.processes += 1;
    if (this.failProcesses > 0) { this.failProcesses -= 1; throw new Error("AI timeout"); }
    this.statuses.set(remoteTicketId, "processed");
    return { remoteTicketId, processingStatus: "processed" };
  }

  async status(remoteTicketId: number): Promise<UploadReceipt> {
    return { remoteTicketId, processingStatus: this.statuses.get(remoteTicketId) ?? "received" };
  }
}

beforeEach(async () => {
  queue = new CaptureQueue(new IDBFactory(), `sync-${Math.random()}`);
  await queue.open();
});

describe("processing queue", () => {
  it("runs the required upload and AI lifecycle", async () => {
    await queue.enqueue(capture("ticket-41"));
    const transport = new FakeTransport();
    const result = await runQueueCycle(queue, transport);
    expect(result.uploaded).toBe(1);
    expect(result.processed).toBe(1);
    expect((await queue.get("ticket-41"))!.status).toBe("PROCESSED");
  });

  it("keeps failed uploads and retries with bounded backoff", async () => {
    await queue.enqueue(capture("ticket-42"));
    const transport = new FakeTransport();
    transport.failUploads = 1;
    await runQueueCycle(queue, transport);
    const failed = (await queue.get("ticket-42"))!;
    expect(failed.status).toBe("UPLOAD_FAILED");
    expect(failed.blob.size).toBe(2048);
    expect(failed.nextAttemptAt).not.toBeNull();
    await queue.retry(failed.id);
    await runQueueCycle(queue, transport);
    expect((await queue.get(failed.id))!.status).toBe("PROCESSED");
  });

  it("recovers a failed AI request without uploading the image twice", async () => {
    await queue.enqueue(capture("ticket-43"));
    const transport = new FakeTransport();
    transport.failProcesses = 1;
    await runQueueCycle(queue, transport);
    const failed = (await queue.get("ticket-43"))!;
    expect(failed.status).toBe("PROCESSING_FAILED");
    expect(failed.remoteTicketId).toBe(43);
    expect(transport.uploads).toBe(1);
    await queue.retryProcessing(failed.id);
    const receipt = await transport.process(failed.remoteTicketId!);
    await queue.transition(failed.id, "PROCESSED", { lastError: null });
    expect(receipt.processingStatus).toBe("processed");
    expect(transport.uploads).toBe(1);
  });

  it("processes one AI ticket at a time while uploading more captures", async () => {
    await queue.enqueue(capture("ticket-51"));
    await queue.enqueue(capture("ticket-52"));
    await queue.enqueue(capture("ticket-53"));
    const transport = new FakeTransport();
    await runQueueCycle(queue, transport, { uploadConcurrency: 3 });
    expect(transport.uploads).toBe(3);
    expect(transport.processes).toBe(1);
    const counts = await queue.countByStatus();
    expect(counts.PROCESSED).toBe(1);
    expect(counts.RECEIVED).toBe(2);
  });

  it("reconciles a server-completed request after refresh", async () => {
    await queue.enqueue(capture("ticket-61"));
    const transport = new FakeTransport();
    const claimed = await queue.claimNext();
    await queue.transition(claimed!.id, "RECEIVED", { remoteTicketId: 61 });
    await queue.claimNextForProcessing();
    transport.statuses.set(61, "processed");
    const result = await runQueueCycle(queue, transport);
    expect(result.reconciled).toBe(1);
    expect((await queue.get("ticket-61"))!.status).toBe("PROCESSED");
  });
});
