"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/lib/i18n";
import { ScannerAccess } from "@/components/ScannerAccess";

interface SessionInfo { id: number; class_name: string; template_id: string; expected_ticket_count: number; capture_mode: string; status: string; radar_confirmed: boolean; }
interface Slice { category: string; label_en: string; label_ur: string; count: number; share: number; is_misconception: boolean; }
interface Radar { tickets_captured: number; tickets_processed: number; results_confirmed: number; needs_review_count: number; unreadable_count: number; correct_percentage: number; largest_misconception_share: number; slices: Slice[]; }
interface Result { id: number; anonymous_ticket_code: string; question_id: string; visible_work: string | null; final_answer: string | null; current_category: string; category_label_en: string; category_label_ur: string; combined_confidence: number; uncertainty_reason: string | null; evidence_url: string | null; status: string; }
interface Category { id: string; label_en: string; label_ur: string; }
interface ProcessStatus { total: number; received: number; processing: number; processed: number; needs_review: number; failed: number; }

export default function SessionPage() {
  const { id } = useParams<{ id: string }>();
  const { language } = useLanguage();
  const ur = language === "ur";
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [radar, setRadar] = useState<Radar | null>(null);
  const [review, setReview] = useState<Result[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [processing, setProcessing] = useState<ProcessStatus | null>(null);
  const [selected, setSelected] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const responses = await Promise.all([
        fetch(`/api/sessions/${id}`, { cache: "no-store" }),
        fetch(`/api/sessions/${id}/radar`, { cache: "no-store" }),
        fetch(`/api/sessions/${id}/review-queue`, { cache: "no-store" }),
        fetch(`/api/sessions/${id}/results`, { cache: "no-store" }),
        fetch("/api/categories", { cache: "no-store" }),
        fetch(`/api/sessions/${id}/processing-status`, { cache: "no-store" }),
      ]);
      if (responses.some((response) => !response.ok)) throw new Error("api");
      const [a, b, c, d, e, f] = await Promise.all(responses.map((response) => response.json()));
      setSession(a); setRadar(b); setReview(c); setResults(d); setCategories(e); setProcessing(f);
    } catch { setError(ur ? "سیشن لوڈ نہیں ہو سکا۔" : "The session could not be loaded."); }
    setLoading(false);
  }, [id, ur]);
  useEffect(() => { void load(); }, [load]);

  const demo = session?.capture_mode === "fixture" || session?.class_name?.includes("Demo data") || false;
  const reviewCategories = useMemo(() => categories.filter((category) => category.id !== "NEEDS_TEACHER_REVIEW"), [categories]);

  async function correct(result: Result) {
    const next = selected[result.id] ?? "CORRECT";
    const response = await fetch(`/api/question-results/${result.id}/override`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ new_category: next, note: "Teacher review in Samajh dashboard." }),
    });
    if (!response.ok) setError(ur ? "تصحیح محفوظ نہیں ہوئی۔" : "The correction was not saved.");
    await load();
  }

  async function exclude(result: Result) {
    const response = await fetch(`/api/question-results/${result.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ exclude: true, note: "Teacher excluded an invalid or unusable result in the Samajh dashboard." }),
    });
    if (!response.ok) setError(ur ? "نتیجہ خارج نہیں ہوا۔" : "The result was not excluded.");
    await load();
  }

  async function confirmRadar() {
    const response = await fetch(`/api/sessions/${id}/confirm-radar`, { method: "POST" });
    if (!response.ok) setError(ur ? "ریڈار کی تصدیق نہیں ہوئی۔" : "The radar could not be confirmed.");
    await load();
  }

  if (loading) return <main className="page"><div className="loading-card">{ur ? "سیشن لوڈ ہو رہا ہے…" : "Loading session…"}</div></main>;
  if (!session || !radar) return <main className="page"><div className="error-card">{error ?? "Session unavailable."}</div></main>;

  return (
    <main className="page session-page">
      <header className="session-header"><div><Link href="/sessions">← {ur ? "سیشن" : "Sessions"}</Link><h1>{session.class_name}</h1><p>{ur ? "مختلف مخرج والی کسور" : "Adding fractions with unlike denominators"}</p></div>{demo ? <span className="demo-label">DEMO MODE · {ur ? "فرضی ڈیٹا" : "SYNTHETIC DATA"}</span> : <span className="source-badge local-ai">{ur ? "مقامی، نجی نظام" : "Local, private system"}</span>}</header>
      {error ? <div className="error-card" role="alert">{error}<button onClick={() => void load()}>{ur ? "دوبارہ" : "Retry"}</button></div> : null}

      <nav className="action-grid">
        <a className="action-card" target="_blank" href={`/api/templates/${session.template_id}/print?count=${session.expected_ticket_count}`}><b>{ur ? "پرچے پرنٹ کریں" : "Print tickets"}</b><span>A4 landscape · 100%</span></a>
        <Link className="action-card" href={`/scan?session=${id}&mode=single`}><b>{ur ? "ایک پرچہ سکین" : "Single scanner"}</b><span>{ur ? "خودکار + دستی" : "Automatic + manual"}</span></Link>
        <Link className="action-card" href={`/scan?session=${id}&mode=batch`}><b>{ur ? "بیچ سکین" : "Batch scanner"}</b><span>2–5 {ur ? "پرچے" : "tickets"}</span></Link>
        <a className="action-card" href={`/api/sessions/${id}/export.csv`}><b>{ur ? "CSV برآمد" : "Export CSV"}</b><span>EMIS-ready</span></a>
        <a className="action-card" href="#phone-scanner"><b>{ur ? "فون سکینر کھولیں" : "Open Phone Scanner"}</b><span>QR · LAN · upload fallback</span></a>
      </nav>

      <ScannerAccess sessionId={Number(id)} onUploadComplete={() => void load()} />

      <section className="metric-grid">
        <div><strong>{radar.tickets_captured}</strong><span>{ur ? "پرچے" : "tickets"}</span></div>
        <div><strong>{radar.results_confirmed}</strong><span>{ur ? "تصدیق شدہ نتائج" : "confirmed results"}</span></div>
        <div><strong>{radar.needs_review_count}</strong><span>{ur ? "جائزہ درکار" : "need review"}</span></div>
        <div><strong>{Math.round(radar.correct_percentage * 100)}%</strong><span>{ur ? "درست" : "correct"}</span></div>
      </section>

      <section className="panel processing-panel"><div><h2>{ur ? "پروسیسنگ قطار" : "Processing queue"}</h2><p>{processing?.received ?? 0} received · {processing?.processing ?? 0} AI · {processing?.processed ?? 0} processed · {processing?.failed ?? 0} failed</p></div><div className="progress-track"><span style={{ width: `${processing?.total ? ((processing.processed + processing.needs_review) / processing.total) * 100 : 0}%` }} /></div></section>

      <section className="panel radar-panel">
        <div className="section-heading"><div><span className="eyebrow">{ur ? "صرف تصدیق شدہ ثبوت" : "CONFIRMED EVIDENCE ONLY"}</span><h2>{ur ? "غلط فہمی ریڈار" : "Misconception radar"}</h2></div><div>{radar.needs_review_count > 0 ? (ur ? `${radar.needs_review_count} غیر حل شدہ نتائج فیصد میں شامل نہیں` : `${radar.needs_review_count} unresolved results excluded from percentages`) : (ur ? "تمام نتائج حل شدہ" : "All results resolved")}</div></div>
        <div className="radar-bars">{radar.slices.map((slice) => <div className="radar-row" key={slice.category}><div><b>{ur ? slice.label_ur : slice.label_en}</b><span>{slice.count}</span></div><div className="bar-track"><span className={slice.is_misconception ? "misconception" : "correct"} style={{ width: `${slice.share * 100}%` }} /></div><strong>{Math.round(slice.share * 100)}%</strong></div>)}</div>
        <div className="panel-actions"><button className="primary-button" disabled={session.radar_confirmed} onClick={() => void confirmRadar()}>{session.radar_confirmed ? (ur ? "ریڈار تصدیق شدہ" : "Radar confirmed") : (ur ? "ریڈار کی تصدیق" : "Confirm radar")}</button><Link className="secondary-button" href={`/sessions/${id}/lesson`}>{ur ? "پانچ منٹ کا سبق" : "Open five-minute lesson"}</Link><Link href={`/sessions/${id}/report`}>{ur ? "حتمی رپورٹ" : "Final report"}</Link></div>
      </section>

      <section className="panel review-panel"><div className="section-heading"><h2>{ur ? "استاد کی جائزہ قطار" : "Teacher review queue"}</h2><span className="status-pill review">{review.length}</span></div>{review.length === 0 ? <p className="success-text">{ur ? "کوئی غیر حل شدہ نتیجہ نہیں۔" : "No unresolved results."}</p> : <div className="review-grid">{review.slice(0, 8).map((result) => <article className="evidence-card" key={result.id}>{result.evidence_url ? <img src={`/api${result.evidence_url}`} alt={ur ? "طلبہ کے کام کا ثبوت" : "Student work evidence"} /> : <div className="image-missing">{ur ? "تصویر دستیاب نہیں" : "Evidence unavailable"}</div>}<div><b>{result.anonymous_ticket_code} · {result.question_id}</b><p>{result.visible_work ?? result.final_answer ?? (ur ? "ناقابل مطالعہ" : "Unreadable")}</p><small>{result.uncertainty_reason}</small><select aria-label={ur ? `${result.anonymous_ticket_code} کے لیے فیصلہ` : `Decision for ${result.anonymous_ticket_code} ${result.question_id}`} value={selected[result.id] ?? "CORRECT"} onChange={(event) => setSelected((old) => ({ ...old, [result.id]: event.target.value }))}>{reviewCategories.map((category) => <option key={category.id} value={category.id}>{ur ? category.label_ur : category.label_en}</option>)}</select><div className="review-actions"><button onClick={() => void correct(result)}>{ur ? "فیصلہ محفوظ کریں" : "Save decision"}</button><button className="danger-button" onClick={() => void exclude(result)}>{ur ? "غلط نتیجہ خارج کریں" : "Exclude invalid result"}</button></div></div></article>)}</div>}</section>

      <section className="panel"><div className="section-heading"><h2>{ur ? "ثبوت براؤزر" : "Evidence browser"}</h2><span>{results.length} {ur ? "نتائج" : "results"}</span></div><div className="evidence-browser">{results.slice(0, 12).map((result) => <article key={result.id}>{result.evidence_url ? <img src={`/api${result.evidence_url}`} alt="Evidence" loading="lazy" /> : null}<b>{result.anonymous_ticket_code} · {result.question_id}</b><span>{ur ? result.category_label_ur : result.category_label_en}</span><small>{Math.round(result.combined_confidence * 100)}% · {result.status}</small></article>)}</div>{results.length > 12 ? <p className="muted">{ur ? "CSV میں تمام نتائج شامل ہیں۔" : "All results are included in the CSV export."}</p> : null}</section>
    </main>
  );
}
