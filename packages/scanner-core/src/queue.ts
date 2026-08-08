/**
 * The offline capture queue.
 *
 * One rule drives the whole design: a captured image is written to IndexedDB
 * *before* an upload is attempted, and nothing removes it until the server has
 * acknowledged it. A classroom in Pakistan is exactly where the network drops
 * mid-session, and a scanner that loses a child's work because the Wi-Fi
 * flickered is worse than no scanner — the paper has already been handed back.
 *
 * Status transitions are validated rather than assigned freely. An illegal
 * move throws, because the failure it prevents (a record marked RECEIVED that
 * was never sent) is silent and unrecoverable.
 */

export type QueueStatus =
  | "CAPTURED_LOCALLY"
  | "PENDING_UPLOAD"
  | "UPLOADING"
  | "RECEIVED"
  | "UPLOAD_FAILED"
  | "PROCESSING"
  | "PROCESSED"
  | "NEEDS_REVIEW"
  | "PROCESSING_FAILED";

/** The documented lifecycle from docs/ARCHITECTURE.md, as data. */
const ALLOWED: Record<QueueStatus, QueueStatus[]> = {
  CAPTURED_LOCALLY: ["PENDING_UPLOAD"],
  PENDING_UPLOAD: ["UPLOADING"],
  UPLOADING: ["RECEIVED", "UPLOAD_FAILED"],
  // A failed upload goes back into the queue, never to a terminal state.
  UPLOAD_FAILED: ["PENDING_UPLOAD"],
  RECEIVED: ["PROCESSING"],
  PROCESSING: ["PROCESSED", "NEEDS_REVIEW", "PROCESSING_FAILED"],
  PROCESSED: [],
  NEEDS_REVIEW: [],
  PROCESSING_FAILED: ["PROCESSING"],
};

export function canTransition(from: QueueStatus, to: QueueStatus): boolean {
  return ALLOWED[from].includes(to);
}

export interface QueuedCapture {
  id: string;
  sessionId: number | null;
  status: QueueStatus;
  capturedAt: number;
  updatedAt: number;
  /** The compressed image. Never dropped while the record is un-uploaded. */
  blob: Blob;
  byteSize: number;
  width: number;
  height: number;
  /** Perceptual hash used for duplicate suppression. */
  hash: string;
  ticketId: string | null;
  /** Quality metadata travelling with the upload, for the backend's records. */
  quality: Record<string, number> | null;
  attempts: number;
  processingAttempts: number;
  lastError: string | null;
  /** Earliest automatic retry time. Null means manual retry is required. */
  nextAttemptAt: number | null;
  /** Server-side ticket row id, once the upload has been acknowledged. */
  remoteTicketId: number | null;
  /** Original multi-ticket frame retained separately for audit/recovery. */
  sourceBatchId?: string | null;
}

export interface BatchOriginal {
  id: string;
  capturedAt: number;
  blob: Blob;
  byteSize: number;
  width: number;
  height: number;
  ticketCount: number;
}

export type NewCapture = Omit<
  QueuedCapture,
  "id" | "status" | "updatedAt" | "attempts" | "lastError" | "remoteTicketId"
  | "processingAttempts" | "nextAttemptAt"
> & { id?: string };

const DB_NAME = "samajh-scanner";
const DB_VERSION = 2;
const STORE = "captures";
const BATCH_STORE = "batch-originals";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export class CaptureQueue {
  private db: IDBDatabase | null = null;

  constructor(
    private readonly factory: IDBFactory = indexedDB,
    private readonly name: string = DB_NAME,
  ) {}

  async open(): Promise<void> {
    if (this.db) return;
    const openRequest = this.factory.open(this.name, DB_VERSION);
    openRequest.onupgradeneeded = () => {
      const db = openRequest.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("capturedAt", "capturedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(BATCH_STORE)) {
        db.createObjectStore(BATCH_STORE, { keyPath: "id" });
      }
    };
    this.db = await request(openRequest);
  }

  private store(mode: IDBTransactionMode): IDBObjectStore {
    if (!this.db) throw new Error("CaptureQueue.open() must be awaited first");
    return this.db.transaction(STORE, mode).objectStore(STORE);
  }

  /**
   * Persist a capture. It enters as CAPTURED_LOCALLY and is immediately marked
   * PENDING_UPLOAD, so a crash between the two cannot leave an orphan the
   * uploader never looks at.
   */
  async enqueue(capture: NewCapture): Promise<QueuedCapture> {
    await this.open();
    const record: QueuedCapture = {
      ...capture,
      id: capture.id ?? cryptoId(),
      status: "PENDING_UPLOAD",
      updatedAt: capture.capturedAt,
      attempts: 0,
      processingAttempts: 0,
      lastError: null,
      nextAttemptAt: capture.capturedAt,
      remoteTicketId: null,
    };
    const store = this.store("readwrite");
    store.put(record);
    await done(store.transaction);
    return record;
  }

  async get(id: string): Promise<QueuedCapture | undefined> {
    await this.open();
    return request(this.store("readonly").get(id) as IDBRequest<QueuedCapture | undefined>);
  }

  async all(): Promise<QueuedCapture[]> {
    await this.open();
    const records = await request(
      this.store("readonly").getAll() as IDBRequest<QueuedCapture[]>,
    );
    return records
      .map((record) => ({
        ...record,
        status: ((record.status as string) === "UPLOADED" ? "RECEIVED" : record.status),
        processingAttempts: record.processingAttempts ?? 0,
        nextAttemptAt: record.nextAttemptAt === undefined ? record.capturedAt : record.nextAttemptAt,
      } as QueuedCapture))
      .sort((a, b) => a.capturedAt - b.capturedAt);
  }

  async countByStatus(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const record of await this.all()) {
      counts[record.status] = (counts[record.status] ?? 0) + 1;
    }
    return counts;
  }

  /** Preserve the uncropped batch frame before any per-ticket queue writes. */
  async saveBatchOriginal(
    batch: Omit<BatchOriginal, "id"> & { id?: string },
  ): Promise<BatchOriginal> {
    await this.open();
    const record: BatchOriginal = { ...batch, id: batch.id ?? cryptoId() };
    if (!this.db) throw new Error("CaptureQueue.open() must be awaited first");
    const store = this.db.transaction(BATCH_STORE, "readwrite").objectStore(BATCH_STORE);
    store.put(record);
    await done(store.transaction);
    return record;
  }

  async getBatchOriginal(id: string): Promise<BatchOriginal | undefined> {
    await this.open();
    if (!this.db) throw new Error("CaptureQueue.open() must be awaited first");
    const store = this.db.transaction(BATCH_STORE, "readonly").objectStore(BATCH_STORE);
    return request(store.get(id) as IDBRequest<BatchOriginal | undefined>);
  }

  /** Oldest capture waiting to go out, moved to UPLOADING and returned. */
  async claimNext(now = Date.now()): Promise<QueuedCapture | null> {
    const pending = (await this.all()).filter(
      (record) =>
        record.status === "PENDING_UPLOAD" &&
        (record.nextAttemptAt === null ? false : record.nextAttemptAt <= now),
    );
    const next = pending[0];
    if (!next) return null;
    return this.transition(next.id, "UPLOADING", {
      attempts: next.attempts + 1,
    });
  }

  /** Requeue anything stranded mid-upload by a refresh or a crash. */
  async recoverInterrupted(): Promise<number> {
    const stuck = (await this.all()).filter((record) => record.status === "UPLOADING");
    for (const record of stuck) {
      await this.write({
        ...record,
        status: "PENDING_UPLOAD",
        lastError: "Interrupted before the upload completed.",
        updatedAt: record.updatedAt,
      });
    }
    return stuck.length;
  }

  async transition(
    id: string,
    to: QueueStatus,
    patch: Partial<QueuedCapture> = {},
  ): Promise<QueuedCapture> {
    const record = await this.get(id);
    if (!record) throw new Error(`No queued capture ${id}`);
    if (!canTransition(record.status, to)) {
      throw new Error(`Illegal queue transition ${record.status} -> ${to} for ${id}`);
    }
    const updated: QueuedCapture = {
      ...record,
      ...patch,
      status: to,
      updatedAt: patch.updatedAt ?? record.updatedAt,
    };
    await this.write(updated);
    return updated;
  }

  async markFailed(id: string, error: string): Promise<QueuedCapture> {
    const record = await this.get(id);
    if (!record) throw new Error(`No queued capture ${id}`);
    const exhausted = record.attempts >= 5;
    const delay = Math.min(60_000, 1000 * 2 ** Math.max(0, record.attempts - 1));
    return this.transition(id, "UPLOAD_FAILED", {
      lastError: error,
      nextAttemptAt: exhausted ? null : Date.now() + delay,
    });
  }

  async retry(id: string): Promise<QueuedCapture> {
    return this.transition(id, "PENDING_UPLOAD", {
      lastError: null,
      nextAttemptAt: Date.now(),
    });
  }

  async claimNextForProcessing(now = Date.now()): Promise<QueuedCapture | null> {
    const next = (await this.all()).find(
      (record) =>
        record.status === "RECEIVED" ||
        (record.status === "PROCESSING_FAILED" &&
          record.nextAttemptAt !== null && record.nextAttemptAt <= now),
    );
    if (!next) return null;
    return this.transition(next.id, "PROCESSING", {
      processingAttempts: next.processingAttempts + 1,
      lastError: null,
    });
  }

  async retryProcessing(id: string): Promise<QueuedCapture> {
    const record = await this.get(id);
    return this.transition(id, "PROCESSING", {
      processingAttempts: (record?.processingAttempts ?? 0) + 1,
      lastError: null,
      nextAttemptAt: Date.now(),
    });
  }

  async markProcessingFailed(id: string, error: string): Promise<QueuedCapture> {
    const record = await this.get(id);
    if (!record) throw new Error(`No queued capture ${id}`);
    const exhausted = record.processingAttempts >= 3;
    const delay = Math.min(120_000, 5000 * 2 ** Math.max(0, record.processingAttempts - 1));
    return this.transition(id, "PROCESSING_FAILED", {
      lastError: error,
      nextAttemptAt: exhausted ? null : Date.now() + delay,
    });
  }

  /** Retry everything that failed — the "reconnected" path. */
  async retryAllFailed(): Promise<number> {
    const failed = (await this.all()).filter((r) => r.status === "UPLOAD_FAILED");
    for (const record of failed) await this.retry(record.id);
    return failed.length;
  }

  async requeueDueFailures(now = Date.now()): Promise<number> {
    const due = (await this.all()).filter(
      (record) =>
        record.status === "UPLOAD_FAILED" &&
        record.nextAttemptAt !== null && record.nextAttemptAt <= now,
    );
    for (const record of due) await this.retry(record.id);
    return due.length;
  }

  /**
   * Remove records the backend has finished with.
   *
   * Only terminal, server-acknowledged states are eligible. Nothing here can
   * delete an image that has not reached the server.
   */
  async purgeSettled(): Promise<number> {
    const settled = (await this.all()).filter(
      (record) => record.status === "PROCESSED" || record.status === "NEEDS_REVIEW",
    );
    if (settled.length === 0) return 0;
    const store = this.store("readwrite");
    for (const record of settled) store.delete(record.id);
    await done(store.transaction);
    return settled.length;
  }

  private async write(record: QueuedCapture): Promise<void> {
    await this.open();
    const store = this.store("readwrite");
    store.put(record);
    await done(store.transaction);
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

function cryptoId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `cap-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}
