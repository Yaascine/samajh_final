"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { SessionCreator } from "@/components/SessionCreator";
import { LessonSummary, ProcessStatus, RadarSummary, SessionSummary, jsonOrThrow } from "@/lib/product";
import { useLanguage } from "@/lib/i18n";

type SessionData = SessionSummary & { processing: ProcessStatus; radar: RadarSummary };

export default function DashboardPage() {
  const { language } = useLanguage(); const ur = language === "ur";
  const [sessions, setSessions] = useState<SessionData[]>([]);
  const [lessons, setLessons] = useState<LessonSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);

  async function load() {
    setLoading(true); setError(null);
    try {
      const rows = await jsonOrThrow<SessionSummary[]>("/api/sessions");
      const enriched = await Promise.all(rows.slice(0, 8).map(async (session) => ({ ...session, processing: await jsonOrThrow<ProcessStatus>(`/api/sessions/${session.id}/processing-status`), radar: await jsonOrThrow<RadarSummary>(`/api/sessions/${session.id}/radar`) })));
      setSessions(enriched);
      setLessons(await jsonOrThrow<LessonSummary[]>("/api/lessons"));
    } catch { setError(ur ? "ڈیش بورڈ لوڈ نہیں ہو سکا۔" : "The dashboard could not be loaded."); }
    setLoading(false);
  }
  useEffect(() => { void load(); }, [ur]);
  const totals = useMemo(() => sessions.reduce((sum, row) => ({ tickets: sum.tickets + row.radar.tickets_captured, pending: sum.pending + row.radar.needs_review_count, attention: sum.attention + row.radar.slices.filter((slice) => slice.is_misconception).reduce((n, slice) => n + slice.count, 0), complete: sum.complete + row.processing.processed + row.processing.needs_review, total: sum.total + row.processing.total }), { tickets: 0, pending: 0, attention: 0, complete: 0, total: 0 }), [sessions]);
  async function demo() { setDemoBusy(true); try { const session = await jsonOrThrow<{ id: number }>(`/api/demo/seed?preferred_language=${language}`, { method: "POST" }); window.location.assign(`/sessions/${session.id}`); } catch { setError(ur ? "ڈیمو تیار نہیں ہوا۔" : "Demo Mode could not be prepared."); setDemoBusy(false); } }

  return <div className="product-page dashboard-product">
    <section className="page-lead"><div><h2>{ur ? "آج کی کلاس کو سمجھیں" : "Understand today's class"}</h2><p>{ur ? "حقیقی سیشن، زیر التوا جائزے، اور تیار سبق ایک جگہ۔" : "Current sessions, pending evidence reviews, and generated lessons in one place."}</p></div><Link className="button secondary" href="/scan">{ur ? "پرچے سکین کریں" : "Scan tickets"}</Link></section>
    {error ? <div className="notice error" role="alert">{error}<button onClick={() => void load()}>{ur ? "دوبارہ" : "Retry"}</button></div> : null}
    <section className="metric-strip" aria-label="Classroom totals">
      <div><strong>{loading ? "…" : totals.tickets}</strong><span>{ur ? "سکین شدہ پرچے" : "Scanned tickets"}</span></div>
      <div><strong>{loading ? "…" : totals.total ? `${Math.round(totals.complete / totals.total * 100)}%` : "0%"}</strong><span>{ur ? "پروسیسنگ مکمل" : "Processing complete"}</span></div>
      <div><strong>{loading ? "…" : totals.attention}</strong><span>{ur ? "غلط فہمیاں" : "Misconception results"}</span></div>
      <div><strong>{loading ? "…" : totals.pending}</strong><span>{ur ? "زیر التوا جائزے" : "Pending reviews"}</span></div>
    </section>
    <section className="dashboard-layout">
      <div className="surface"><div className="section-title"><div><h3>{ur ? "موجودہ اور حالیہ سیشن" : "Current and recent sessions"}</h3><p>{ur ? "تمام اعداد حقیقی مقامی ڈیٹا سے ہیں۔" : "All counts come from the local database."}</p></div><Link href="/sessions">{ur ? "سب دیکھیں" : "View all"}</Link></div>
        {loading ? <div className="skeleton-list"><i /><i /><i /></div> : sessions.length === 0 ? <div className="empty-state"><h4>{ur ? "ابھی کوئی سیشن نہیں" : "No sessions yet"}</h4><p>{ur ? "پہلا کلاس روم سیشن بنائیں۔" : "Create the first classroom session below."}</p></div> : <div className="data-list">{sessions.slice(0, 5).map((session) => <Link href={`/sessions/${session.id}`} key={session.id}><div><b>{session.class_name ?? `Session ${session.id}`}</b><span>{new Date(session.created_at).toLocaleDateString()} | {session.radar.tickets_captured}/{session.expected_ticket_count} {ur ? "پرچے" : "tickets"}</span></div><span className={`state ${session.status}`}>{session.status}</span></Link>)}</div>}
      </div>
      <aside className="surface lesson-glance"><h3>{ur ? "حالیہ سبق" : "Recent lessons"}</h3>{lessons.length === 0 ? <div className="empty-state small"><p>{ur ? "ریڈار کی تصدیق کے بعد سبق یہاں آئیں گے۔" : "Lessons appear after a radar is confirmed."}</p></div> : lessons.slice(0, 3).map((lesson) => <Link key={lesson.id} href={`/sessions/${lesson.session_id}/lesson`}><b>{lesson.main_misconception.replaceAll("_", " ")}</b><span>{lesson.is_fallback ? (ur ? "تیار متبادل" : "Prepared fallback") : "Ollama"} | {new Date(lesson.created_at).toLocaleDateString()}</span></Link>)}</aside>
    </section>
    <section className="surface create-section"><div><h3>{ur ? "نیا سیشن" : "Create a session"}</h3><p>{ur ? "کلاس منتخب کریں، پرچوں کی تعداد بتائیں، پھر سکین شروع کریں۔" : "Choose a class, ticket count, and capture mode."}</p></div><SessionCreator compact /></section>
    <section className="demo-callout"><div><span>DEMO MODE</span><h3>{ur ? "کیمرے یا Ollama کے بغیر مکمل بہاؤ دیکھیں" : "Run the full flow without camera or Ollama"}</h3><p>{ur ? "15 واضح طور پر لیبل شدہ مصنوعی گمنام پرچے۔" : "15 clearly labelled synthetic anonymous tickets. No fabricated live statistics."}</p></div><button className="button secondary" disabled={demoBusy} onClick={() => void demo()}>{demoBusy ? (ur ? "تیار ہو رہا ہے…" : "Preparing…") : (ur ? "ڈیمو شروع کریں" : "Launch Demo Mode")}</button></section>
  </div>;
}
