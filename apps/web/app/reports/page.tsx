"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { RadarSummary, SessionSummary, jsonOrThrow } from "@/lib/product";
import { useLanguage } from "@/lib/i18n";

export default function ReportsPage() {
  const { language } = useLanguage(); const ur = language === "ur"; const [rows, setRows] = useState<Array<SessionSummary & { radar: RadarSummary }>>([]); const [error, setError] = useState(false);
  useEffect(() => { void jsonOrThrow<SessionSummary[]>("/api/sessions?include_archived=true").then((sessions) => Promise.all(sessions.map(async (session) => ({ ...session, radar: await jsonOrThrow<RadarSummary>(`/api/sessions/${session.id}/radar`) })))).then(setRows).catch(() => setError(true)); }, []);
  return <div className="product-page"><section className="page-lead"><div><h2>{ur ? "سیشن رپورٹس" : "Session reports"}</h2><p>{ur ? "تصدیق شدہ نتائج، غیر حل شدہ تعداد، اور EMIS کے لیے CSV۔" : "Confirmed outcomes, unresolved counts, and CSV exports for each session."}</p></div></section>{error ? <div className="notice error">{ur ? "رپورٹس لوڈ نہیں ہوئیں۔" : "Reports could not be loaded."}</div> : null}<section className="surface report-index">{rows.length === 0 ? <div className="empty-state"><h3>{ur ? "کوئی رپورٹ نہیں" : "No reports yet"}</h3></div> : rows.map((row) => <div className="report-index-row" key={row.id}><div><b>{row.class_name ?? `Session ${row.id}`}</b><span>{new Date(row.created_at).toLocaleDateString()} | {row.radar.tickets_captured} {ur ? "پرچے" : "tickets"}</span></div><div><strong>{row.radar.results_confirmed}</strong><span>{ur ? "تصدیق شدہ" : "confirmed"}</span></div><div><strong>{row.radar.needs_review_count}</strong><span>{ur ? "غیر حل شدہ" : "unresolved"}</span></div><div className="row-actions"><Link href={`/sessions/${row.id}/report`}>{ur ? "رپورٹ" : "Report"}</Link><a href={`/api/sessions/${row.id}/export.csv`}>CSV</a></div></div>)}</section></div>;
}
