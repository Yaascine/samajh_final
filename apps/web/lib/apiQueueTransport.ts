"use client";

import type {
  QueueTransport,
  QueuedCapture,
  UploadReceipt,
} from "@samajh/scanner-core";

interface TicketResponse {
  id: number;
  processing_status: UploadReceipt["processingStatus"];
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal, cache: "no-store" });
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Request timed out. The image is still stored locally.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function ticket(response: Response): Promise<TicketResponse> {
  const body = await response.json().catch(() => null) as TicketResponse | null;
  if (!response.ok || !body || typeof body.id !== "number") {
    throw new Error(`Server request failed (${response.status}).`);
  }
  return body;
}

export class BrowserQueueTransport implements QueueTransport {
  constructor(private readonly base = "/api") {}

  async upload(record: QueuedCapture): Promise<UploadReceipt> {
    if (record.sessionId === null) throw new Error("Choose a class session before uploading.");
    const form = new FormData();
    form.append("image", record.blob, `${record.id}.webp`);
    form.append("client_capture_id", record.id);
    const response = await fetchWithTimeout(
      `${this.base}/sessions/${record.sessionId}/tickets/upload`,
      { method: "POST", body: form },
      30_000,
    );
    if (response.status === 409) {
      const body = await response.json().catch(() => null) as {
        detail?: { existing_ticket_id?: number };
      } | null;
      const existing = body?.detail?.existing_ticket_id;
      if (typeof existing === "number") return this.status(existing);
    }
    const body = await ticket(response);
    return { remoteTicketId: body.id, processingStatus: body.processing_status };
  }

  async process(remoteTicketId: number): Promise<UploadReceipt> {
    const response = await fetchWithTimeout(
      `${this.base}/tickets/${remoteTicketId}/process`,
      { method: "POST" },
      140_000,
    );
    if (response.status === 409) return this.status(remoteTicketId);
    const body = await ticket(response);
    return { remoteTicketId: body.id, processingStatus: body.processing_status };
  }

  async status(remoteTicketId: number): Promise<UploadReceipt> {
    const body = await ticket(await fetchWithTimeout(
      `${this.base}/tickets/${remoteTicketId}`,
      { method: "GET" },
      10_000,
    ));
    return { remoteTicketId: body.id, processingStatus: body.processing_status };
  }
}
