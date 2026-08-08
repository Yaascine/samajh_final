import "fake-indexeddb/auto";

import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { CaptureQueue, canTransition, type NewCapture } from "../src/queue";

let queue: CaptureQueue;
let counter = 0;

function capture(over: Partial<NewCapture> = {}): NewCapture {
  counter += 1;
  return {
    sessionId: 7,
    capturedAt: 1_700_000_000_000 + counter * 1000,
    blob: new Blob([new Uint8Array(1024)], { type: "image/webp" }),
    byteSize: 1024,
    width: 1600,
    height: 2263,
    hash: `0f1e2d3c4b5a69${counter.toString(16).padStart(2, "0")}`,
    ticketId: null,
    quality: { blur: 812, meanLuma: 171 },
    ...over,
  };
}

beforeEach(async () => {
  // A fresh IndexedDB per test; state leaking between them would hide exactly
  // the persistence bugs this suite exists to catch.
  queue = new CaptureQueue(new IDBFactory(), "samajh-scanner-test");
  await queue.open();
});

describe("transition table", () => {
  it("permits the documented lifecycle", () => {
    expect(canTransition("CAPTURED_LOCALLY", "PENDING_UPLOAD")).toBe(true);
    expect(canTransition("PENDING_UPLOAD", "UPLOADING")).toBe(true);
    expect(canTransition("UPLOADING", "RECEIVED")).toBe(true);
    expect(canTransition("UPLOADING", "UPLOAD_FAILED")).toBe(true);
    expect(canTransition("UPLOAD_FAILED", "PENDING_UPLOAD")).toBe(true);
    expect(canTransition("RECEIVED", "PROCESSING")).toBe(true);
    expect(canTransition("PROCESSING", "NEEDS_REVIEW")).toBe(true);
  });

  it("refuses to let a capture reach RECEIVED without being sent", () => {
    expect(canTransition("PENDING_UPLOAD", "RECEIVED")).toBe(false);
    expect(canTransition("UPLOAD_FAILED", "RECEIVED")).toBe(false);
    expect(canTransition("CAPTURED_LOCALLY", "PROCESSED")).toBe(false);
  });

  it("treats processed and reviewed captures as terminal", () => {
    expect(canTransition("PROCESSED", "PENDING_UPLOAD")).toBe(false);
    expect(canTransition("NEEDS_REVIEW", "PROCESSING")).toBe(false);
  });
});

describe("enqueue", () => {
  it("stores the image before any upload is attempted", async () => {
    const record = await queue.enqueue(capture());
    expect(record.status).toBe("PENDING_UPLOAD");
    expect(record.attempts).toBe(0);

    const stored = await queue.get(record.id);
    expect(stored).toBeDefined();
    expect(stored!.blob.size).toBe(1024);
  });

  it("keeps captures in the order they were taken", async () => {
    await queue.enqueue(capture({ capturedAt: 3000 }));
    await queue.enqueue(capture({ capturedAt: 1000 }));
    await queue.enqueue(capture({ capturedAt: 2000 }));
    const all = await queue.all();
    expect(all.map((r) => r.capturedAt)).toEqual([1000, 2000, 3000]);
  });

  it("gives every capture a distinct id", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 20; i += 1) ids.add((await queue.enqueue(capture())).id);
    expect(ids.size).toBe(20);
  });
});

describe("batch originals", () => {
  it("preserves the original frame while creating one queue item per ticket", async () => {
    const original = await queue.saveBatchOriginal({
      capturedAt: 1000,
      blob: new Blob([new Uint8Array(4096)], { type: "image/webp" }),
      byteSize: 4096,
      width: 1600,
      height: 1200,
      ticketCount: 3,
    });
    for (let i = 0; i < 3; i += 1) {
      await queue.enqueue(capture({ sourceBatchId: original.id }));
    }
    expect((await queue.getBatchOriginal(original.id))!.blob.size).toBe(4096);
    const captures = await queue.all();
    expect(captures).toHaveLength(3);
    expect(captures.every((record) => record.sourceBatchId === original.id)).toBe(true);
  });
});

describe("upload lifecycle", () => {
  it("claims the oldest pending capture and counts the attempt", async () => {
    await queue.enqueue(capture({ capturedAt: 2000 }));
    await queue.enqueue(capture({ capturedAt: 1000 }));

    const claimed = await queue.claimNext();
    expect(claimed!.capturedAt).toBe(1000);
    expect(claimed!.status).toBe("UPLOADING");
    expect(claimed!.attempts).toBe(1);
  });

  it("does not hand the same capture to two uploaders", async () => {
    await queue.enqueue(capture());
    const first = await queue.claimNext();
    const second = await queue.claimNext();
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });

  it("keeps the image after a failed upload", async () => {
    const record = await queue.enqueue(capture());
    await queue.claimNext();
    const failed = await queue.markFailed(record.id, "Failed to fetch");

    expect(failed.status).toBe("UPLOAD_FAILED");
    expect(failed.lastError).toBe("Failed to fetch");

    const stored = await queue.get(record.id);
    expect(stored!.blob.size).toBe(1024);
  });

  it("retries a failed upload and counts the second attempt", async () => {
    const record = await queue.enqueue(capture());
    await queue.claimNext();
    await queue.markFailed(record.id, "offline");
    await queue.retry(record.id);

    const claimed = await queue.claimNext();
    expect(claimed!.id).toBe(record.id);
    expect(claimed!.attempts).toBe(2);
    expect(claimed!.lastError).toBeNull();
  });

  it("requeues everything that failed when the network comes back", async () => {
    for (let i = 0; i < 3; i += 1) {
      const record = await queue.enqueue(capture());
      await queue.claimNext();
      await queue.markFailed(record.id, "offline");
    }
    expect(await queue.retryAllFailed()).toBe(3);
    expect((await queue.countByStatus()).PENDING_UPLOAD).toBe(3);
  });

  it("refuses an illegal transition rather than corrupting the record", async () => {
    const record = await queue.enqueue(capture());
    await expect(queue.transition(record.id, "RECEIVED")).rejects.toThrow(
      /Illegal queue transition PENDING_UPLOAD -> RECEIVED/,
    );
    expect((await queue.get(record.id))!.status).toBe("PENDING_UPLOAD");
  });

  it("reports an unknown id instead of silently doing nothing", async () => {
    await expect(queue.transition("missing", "UPLOADING")).rejects.toThrow(
      /No queued capture missing/,
    );
  });
});

describe("crash recovery", () => {
  it("survives the page being closed and reopened", async () => {
    const factory = new IDBFactory();
    const first = new CaptureQueue(factory, "samajh-persist-test");
    const record = await first.enqueue(capture());
    first.close();

    const second = new CaptureQueue(factory, "samajh-persist-test");
    const recovered = await second.get(record.id);
    expect(recovered).toBeDefined();
    expect(recovered!.status).toBe("PENDING_UPLOAD");
    expect(recovered!.blob.size).toBe(1024);
  });

  it("requeues a capture stranded mid-upload by a refresh", async () => {
    const record = await queue.enqueue(capture());
    await queue.claimNext();
    expect((await queue.get(record.id))!.status).toBe("UPLOADING");

    // The tab was closed here. Without recovery this record is invisible to
    // claimNext forever and the child's work never leaves the phone.
    expect(await queue.recoverInterrupted()).toBe(1);
    const recovered = await queue.get(record.id);
    expect(recovered!.status).toBe("PENDING_UPLOAD");
    expect(recovered!.lastError).toMatch(/Interrupted/);
    expect((await queue.claimNext())!.id).toBe(record.id);
  });
});

describe("purging", () => {
  async function settle(status: "PROCESSED" | "NEEDS_REVIEW" | "PROCESSING_FAILED") {
    const record = await queue.enqueue(capture());
    await queue.claimNext();
    await queue.transition(record.id, "RECEIVED", { remoteTicketId: 42 });
    await queue.transition(record.id, "PROCESSING");
    await queue.transition(record.id, status);
    return record;
  }

  it("removes captures the backend has finished with", async () => {
    await settle("PROCESSED");
    await settle("NEEDS_REVIEW");
    expect(await queue.purgeSettled()).toBe(2);
    expect(await queue.all()).toHaveLength(0);
  });

  it("never removes a capture that has not reached the server", async () => {
    const pending = await queue.enqueue(capture());
    const failedRecord = await queue.enqueue(capture());
    await queue.claimNext();
    await queue.markFailed(pending.id, "offline");
    await queue.claimNext();
    await queue.markFailed(failedRecord.id, "offline");

    expect(await queue.purgeSettled()).toBe(0);
    expect(await queue.all()).toHaveLength(2);
  });

  it("keeps a capture the backend could not process, so it can be resent", async () => {
    await settle("PROCESSING_FAILED");
    expect(await queue.purgeSettled()).toBe(0);
    expect(await queue.all()).toHaveLength(1);
  });
});
