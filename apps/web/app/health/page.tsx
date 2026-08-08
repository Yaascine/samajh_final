"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n";

export default function HealthPage() {
  const { language } = useLanguage(); const ur = language === "ur";
  const [health, setHealth] = useState<any>(null);
  const [error, setError] = useState(false);
  async function load() {
    setError(false);
    try {
      const [api, ai, storage] = await Promise.all(["/api/health", "/api/health/ai", "/api/health/storage"].map((url) => fetch(url, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(); return r.json(); })));
      setHealth({ api, ai, storage });
    } catch { setError(true); }
  }
  useEffect(() => { void load(); }, []);
  return <main className="page health-page"><Link href="/">← Samajh</Link><h1>{ur ? "سسٹم کی حالت" : "System health"}</h1>{error ? <div className="error-card">{ur ? "مقامی API دستیاب نہیں۔ سرور شروع کریں۔" : "The local API is unavailable. Start the server."}<button onClick={() => void load()}>Retry</button></div> : null}{health ? <div className="health-grid"><section className="panel"><span className="health-dot ok"/><h2>API</h2><p>{health.api.status}</p></section><section className="panel"><span className={`health-dot ${health.ai.available ? "ok" : "bad"}`}/><h2>Ollama</h2><p>{health.ai.message}</p><small>{health.ai.model} · {health.ai.real_ai ? "LOCAL AI" : "NO REAL AI"}{health.ai.last_latency_ms ? ` · ${health.ai.last_latency_ms}ms` : ""}</small></section><section className="panel"><span className={`health-dot ${health.storage.writable ? "ok" : "bad"}`}/><h2>{ur ? "ذخیرہ" : "Storage"}</h2><p>{(health.storage.free_bytes / 1_073_741_824).toFixed(1)} GB {ur ? "خالی" : "free"}</p><small>{health.storage.retention_days}-day retention · {health.storage.writable ? "writable" : "read only"}</small></section></div> : <div className="loading-card">{ur ? "جانچ جاری…" : "Checking…"}</div>}<section className="panel limitations"><h2>{ur ? "مقامی حدود" : "Local limitations"}</h2><ul><li>{ur ? "Mac کے سونے پر سرور اور فون ڈیمو رک جاتے ہیں۔" : "If the Mac sleeps, the server and phone demo stop responding."}</li><li>{ur ? "پہلی AI درخواست سرد حالت میں تقریباً ۳۰–۴۰ سیکنڈ لے سکتی ہے؛ گرم درخواست عموماً ۵ سیکنڈ فی crop ہے۔" : "A cold AI request can take roughly 30–40 seconds; warm work is typically around 5 seconds per crop."}</li><li>{ur ? "Ollama کو براہ راست انٹرنیٹ پر ظاہر نہ کریں۔" : "Never expose Ollama directly to the internet."}</li></ul></section></main>;
}
