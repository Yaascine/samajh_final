"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SessionCreator } from "@/components/SessionCreator";
import { SessionSummary, jsonOrThrow } from "@/lib/product";
import { useLanguage } from "@/lib/i18n";

export default function SessionsPage() {
  const { language } = useLanguage(); const ur = language === "ur";
  const [sessions, setSessions] = useState<SessionSummary[]>([]); const [error, setError] = useState<string | null>(null); const [showArchived, setShowArchived] = useState(false);
  async function load() { try { setSessions(await jsonOrThrow<SessionSummary[]>(`/api/sessions?include_archived=${showArchived}`)); } catch { setError(ur ? "سیشن لوڈ نہیں ہوئے۔" : "Sessions could not be loaded."); } }
  useEffect(() => { void load(); }, [showArchived, ur]);
  async function archive(id: number) { if (!window.confirm(ur ? "یہ سیشن آرکائیو کریں؟" : "Archive this session?")) return; await jsonOrThrow(`/api/sessions/${id}/archive`, { method: "POST" }); await load(); }
  return <div className="product-page"><section className="page-lead"><div><h2>{ur ? "کلاس روم سیشن" : "Classroom sessions"}</h2><p>{ur ? "نیا دور شروع کریں یا پچھلے ثبوت کھولیں۔" : "Start a new round or return to previous classroom evidence."}</p></div><label className="toggle"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />{ur ? "آرکائیو دکھائیں" : "Show archived"}</label></section>
    {error ? <div className="notice error">{error}</div> : null}<section className="surface create-section"><div><h3>{ur ? "نیا سیشن" : "New session"}</h3></div><SessionCreator compact /></section>
    <section className="surface"><div className="section-title"><h3>{showArchived ? (ur ? "تمام سیشن" : "All sessions") : (ur ? "فعال سیشن" : "Active sessions")}</h3><span>{sessions.length}</span></div>{sessions.length === 0 ? <div className="empty-state"><h4>{ur ? "کوئی سیشن نہیں" : "No sessions found"}</h4></div> : <div className="session-table"><div className="table-head"><span>{ur ? "کلاس" : "Class"}</span><span>{ur ? "حالت" : "Status"}</span><span>{ur ? "پرچے" : "Tickets"}</span><span>{ur ? "تاریخ" : "Date"}</span><span /></div>{sessions.map((session) => <div className="table-row" key={session.id}><div><b>{session.class_name ?? `Session ${session.id}`}</b><small>{session.capture_mode}</small></div><span className={`state ${session.status}`}>{session.archived_at ? "archived" : session.status}</span><span>{session.expected_ticket_count}</span><span>{new Date(session.created_at).toLocaleDateString()}</span><div className="row-actions"><Link href={`/sessions/${session.id}`}>{ur ? "کھولیں" : "Open"}</Link>{!session.archived_at ? <button onClick={() => void archive(session.id)}>{ur ? "آرکائیو" : "Archive"}</button> : null}</div></div>)}</div>}</section>
  </div>;
}
