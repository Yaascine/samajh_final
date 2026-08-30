"use client";

import { ChangeEvent, useRef, useState } from "react";
import { useLanguage } from "@/lib/i18n";

type Stage = "idle" | "queued" | "uploading" | "preparing" | "received" | "reading" | "checking" | "review" | "complete" | "failed";

const LABELS: Record<Exclude<Stage, "idle">, [string, string]> = {
  queued: ["Queued", "قطار میں"],
  uploading: ["Uploading", "اپ لوڈ ہو رہا ہے"],
  preparing: ["Preparing image", "تصویر تیار ہو رہی ہے"],
  received: ["Received", "موصول"],
  reading: ["Reading handwriting", "ہاتھ کی لکھائی پڑھی جا رہی ہے"],
  checking: ["Checking misconception", "غلط فہمی چیک ہو رہی ہے"],
  review: ["Needs teacher review", "استاد کا جائزہ درکار"],
  complete: ["Complete", "مکمل"],
  failed: ["Failed", "ناکام"],
};

interface TicketReceipt { id: number; processing_status: string; }

export function TicketPhotoUpload({ sessionId, onComplete }: { sessionId: number; onComplete?: () => void }) {
  const { language } = useLanguage();
  const ur = language === "ur";
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [technical, setTechnical] = useState<string | null>(null);
  const ticketId = useRef<number | null>(null);

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] ?? null;
    setFile(selected);
    setStage(selected ? "queued" : "idle");
    setMessage(null);
    setTechnical(null);
    ticketId.current = null;
  }

  async function processTicket(id: number) {
    setStage("reading");
    const checkingTimer = window.setTimeout(() => setStage("checking"), 8_000);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 360_000);
    try {
      const response = await fetch(`/api/tickets/${id}/process`, { method: "POST", signal: controller.signal });
      const body = await response.json().catch(() => null) as TicketReceipt | { detail?: { message?: string; code?: string } } | null;
      if (!response.ok) {
        const detail = body && "detail" in body ? body.detail : null;
        throw new Error(detail?.message ?? `Processing failed (${response.status}).`);
      }
      const receipt = body as TicketReceipt;
      setStage(receipt.processing_status === "needs_review" ? "review" : "complete");
      setMessage(receipt.processing_status === "needs_review"
        ? (ur ? "تصویر محفوظ ہے۔ غیر یقینی نتیجہ جائزہ قطار میں ہے۔" : "The image is safe. An uncertain result is in teacher review.")
        : (ur ? "پرچہ محفوظ اور پراسیس ہو گیا۔" : "Ticket saved and processed."));
      onComplete?.();
    } catch (reason) {
      setStage("failed");
      const detail = reason instanceof Error ? reason.message : "Processing failed.";
      setMessage(ur ? "پرچہ محفوظ ہے، مگر مقامی AI ابھی مکمل نہیں کر سکا۔ دوبارہ کوشش کریں یا جائزہ کھولیں۔" : "The ticket is safely stored, but local AI could not finish. Retry or open teacher review.");
      setTechnical(detail);
    } finally {
      window.clearTimeout(checkingTimer);
      window.clearTimeout(timeout);
    }
  }

  async function upload() {
    if (!file) return;
    setMessage(null); setTechnical(null); setStage("uploading");
    const preparingTimer = window.setTimeout(() => setStage("preparing"), 700);
    try {
      const form = new FormData();
      form.append("image", file, file.name);
      form.append("client_capture_id", `file-${crypto.randomUUID()}`);
      const response = await fetch(`/api/sessions/${sessionId}/tickets/upload`, { method: "POST", body: form });
      const body = await response.json().catch(() => null) as TicketReceipt | { detail?: { message?: string; code?: string; existing_ticket_id?: number } } | null;
      if (!response.ok) {
        const detail = body && "detail" in body ? body.detail : null;
        throw new Error(detail?.message ?? `Upload failed (${response.status}).`);
      }
      const receipt = body as TicketReceipt;
      ticketId.current = receipt.id;
      setStage("received");
      await processTicket(receipt.id);
    } catch (reason) {
      setStage("failed");
      const detail = reason instanceof Error ? reason.message : "Upload failed.";
      setMessage(ur ? "تصویر اپ لوڈ نہیں ہوئی۔ اصل فائل محفوظ رکھیں اور دوبارہ کوشش کریں۔" : "The photo was not uploaded. Keep the original file and try again.");
      setTechnical(detail);
    } finally {
      window.clearTimeout(preparingTimer);
    }
  }

  const activeLabel = stage === "idle" ? null : LABELS[stage][ur ? 1 : 0];
  return (
    <div className="ticket-upload">
      <div><h3>{ur ? "پرچے کی تصویر اپ لوڈ کریں" : "Upload Ticket Photo"}</h3><p>{ur ? "کیمرہ نیٹ ورک نہ چلے تو تصویر منتخب کریں۔ یہی مقامی پراسیسنگ پائپ لائن استعمال ہوگی۔" : "If camera networking is unavailable, choose a photo. It uses the same local processing pipeline."}</p></div>
      <label className="file-picker"><span>{file?.name ?? (ur ? "تصویر منتخب کریں" : "Choose ticket photo")}</span><input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={choose} /></label>
      <button className="button secondary" type="button" disabled={!file || ["uploading", "preparing", "reading", "checking"].includes(stage)} onClick={() => void upload()}>{activeLabel && stage !== "queued" && stage !== "failed" ? activeLabel : (ur ? "تصویر پراسیس کریں" : "Process photo")}</button>
      {activeLabel ? <div className={`upload-stage ${stage}`} aria-live="polite"><i />{activeLabel}</div> : null}
      {stage === "failed" && ticketId.current ? <button className="text-button" type="button" onClick={() => void processTicket(ticketId.current!)}>{ur ? "AI پراسیسنگ دوبارہ" : "Retry AI processing"}</button> : null}
      {message ? <p className={stage === "failed" ? "form-error" : "success-text"}>{message}</p> : null}
      {technical ? <details><summary>{ur ? "تکنیکی تفصیل" : "Technical details"}</summary><code>{technical}</code></details> : null}
    </div>
  );
}
