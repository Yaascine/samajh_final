"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n";

export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const { language } = useLanguage();
  const ur = language === "ur";
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    void Promise.all([
      fetch(`/api/sessions/${id}`).then((r) => r.json()),
      fetch(`/api/sessions/${id}/radar`).then((r) => r.json()),
      fetch(`/api/sessions/${id}/results`).then((r) => r.json()),
    ]).then(([session, radar, results]) => setData({ session, radar, results })).catch(() => setError(true));
  }, [id]);
  if (error) return <main className="page"><div className="error-card">{ur ? "رپورٹ دستیاب نہیں۔" : "Report unavailable."}</div></main>;
  if (!data) return <main className="page"><div className="loading-card">{ur ? "رپورٹ بن رہی ہے…" : "Building report…"}</div></main>;
  const demo = data.session.class_name?.includes("Demo data");
  return <main className="page report-page">
    <Link href={`/sessions/${id}`}>← {ur ? "سیشن" : "Session"}</Link>
    <header><span className="eyebrow">FINAL REPORT</span><h1>{data.session.class_name}</h1>{demo ? <span className="demo-label">DEMO MODE · SYNTHETIC DATA</span> : null}</header>
    <section className="metric-grid"><div><strong>{data.radar.tickets_captured}</strong><span>{ur ? "پرچے" : "tickets"}</span></div><div><strong>{data.radar.results_confirmed}</strong><span>{ur ? "تصدیق شدہ" : "confirmed"}</span></div><div><strong>{data.radar.needs_review_count}</strong><span>{ur ? "غیر حل شدہ" : "unresolved"}</span></div><div><strong>{Math.round(data.radar.correct_percentage * 100)}%</strong><span>{ur ? "درست" : "correct"}</span></div></section>
    <section className="panel"><h2>{ur ? "تصدیق شدہ تقسیم" : "Confirmed distribution"}</h2>{data.radar.slices.map((slice: any) => <div className="report-row" key={slice.category}><span>{ur ? slice.label_ur : slice.label_en}</span><b>{slice.count} · {Math.round(slice.share * 100)}%</b></div>)}</section>
    <section className="panel"><h2>{ur ? "دیانت داری کی جانچ" : "Honesty checks"}</h2><ul><li>{ur ? "غیر حل شدہ نتائج فیصد سے خارج ہیں۔" : "Unresolved results are excluded from percentages."}</li><li>{ur ? "ہر نتیجہ اصل ثبوت سے منسلک ہے۔" : "Every result retains its evidence link."}</li><li>{ur ? "استاد کی تبدیلیاں تاریخ میں محفوظ ہیں۔" : "Teacher corrections remain in override history."}</li></ul></section>
    <div className="panel-actions"><a className="primary-button" href={`/api/sessions/${id}/export.csv`}>{ur ? "CSV ڈاؤن لوڈ" : "Download CSV"}</a><Link className="secondary-button" href={`/sessions/${id}/lesson`}>{ur ? "سبق کھولیں" : "Open lesson"}</Link></div>
  </main>;
}
