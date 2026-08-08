"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaptureQueue,
  runQueueCycle,
  type QueuedCapture,
} from "@samajh/scanner-core";
import { BrowserQueueTransport } from "./apiQueueTransport";

export function useQueueSync(enabled: boolean) {
  const queueRef = useRef<CaptureQueue | null>(null);
  const running = useRef(false);
  const [records, setRecords] = useState<QueuedCapture[]>([]);
  const [online, setOnline] = useState(true);
  const [lastError, setLastError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (queueRef.current) setRecords(await queueRef.current.all());
  }, []);

  const cycle = useCallback(async () => {
    const queue = queueRef.current;
    if (!enabled || !queue || running.current || !navigator.onLine) return;
    running.current = true;
    try {
      await runQueueCycle(queue, new BrowserQueueTransport(), {
        uploadConcurrency: Number(process.env.NEXT_PUBLIC_SAMAJH_UPLOAD_CONCURRENCY ?? 2),
      });
      setLastError(null);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : "Queue sync failed.");
    } finally {
      running.current = false;
      await refresh();
    }
  }, [enabled, refresh]);

  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    const queue = new CaptureQueue();
    queueRef.current = queue;
    void (async () => {
      await queue.open();
      await queue.recoverInterrupted();
      await refresh();
      await cycle();
    })();
    const timer = setInterval(() => void cycle(), 2000);
    const onOnline = () => {
      setOnline(true);
      void queue.retryAllFailed().then(() => cycle());
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    setOnline(navigator.onLine);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      queue.close();
      queueRef.current = null;
    };
  }, [cycle, refresh]);

  const retry = useCallback(async (id: string) => {
    const queue = queueRef.current;
    if (!queue) return;
    const record = await queue.get(id);
    if (record?.status === "UPLOAD_FAILED") await queue.retry(id);
    else if (record?.status === "PROCESSING_FAILED") await queue.retryProcessing(id);
    await refresh();
    await cycle();
  }, [cycle, refresh]);

  return { records, online, lastError, retry, refresh, cycle };
}
