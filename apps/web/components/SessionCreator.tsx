"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ClassSummary, jsonOrThrow } from "@/lib/product";
import { useLanguage } from "@/lib/i18n";

export function SessionCreator({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const { language } = useLanguage();
  const ur = language === "ur";
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [className, setClassName] = useState("");
  const [count, setCount] = useState(30);
  const [mode, setMode] = useState("single");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void jsonOrThrow<ClassSummary[]>("/api/classes").then(setClasses).catch(() => setError(ur ? "کلاسیں لوڈ نہیں ہوئیں۔" : "Classes could not be loaded.")); }, [ur]);
  useEffect(() => { if (!className && classes[0]) setClassName(classes[0].name); }, [className, classes]);

  async function create() {
    setBusy(true); setError(null);
    try {
      let schoolClass = classes.find((item) => item.name === className.trim());
      if (!schoolClass) schoolClass = await jsonOrThrow<ClassSummary>("/api/classes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: className.trim(), grade: 5 }) });
      const created = await jsonOrThrow<{ id: number }>("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ class_id: schoolClass.id, expected_ticket_count: count, capture_mode: mode, preferred_language: language }) });
      router.push(`/sessions/${created.id}`);
    } catch { setError(ur ? "سیشن نہیں بن سکا۔" : "The session could not be created."); setBusy(false); }
  }

  return <div className={`session-creator ${compact ? "compact" : ""}`}>
    <label>{ur ? "کلاس" : "Class"}<input list="class-options" value={className} onChange={(event) => setClassName(event.target.value)} placeholder={ur ? "مثلاً کلاس 5-A" : "For example, Class 5-A"} /><datalist id="class-options">{classes.map((item) => <option key={item.id} value={item.name} />)}</datalist></label>
    <label>{ur ? "پرچے" : "Tickets"}<input type="number" min={1} max={200} value={count} onChange={(event) => setCount(Number(event.target.value))} /></label>
    <label>{ur ? "موڈ" : "Mode"}<select value={mode} onChange={(event) => setMode(event.target.value)}><option value="single">{ur ? "ایک" : "Single"}</option><option value="batch">{ur ? "بیچ 2-5" : "Batch 2-5"}</option></select></label>
    <button className="button primary" disabled={busy || !className.trim()} onClick={() => void create()}>{busy ? (ur ? "بن رہا ہے…" : "Creating…") : (ur ? "سیشن بنائیں" : "Create session")}</button>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
  </div>;
}
