"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { jsonOrThrow } from "@/lib/product";

interface Summary { total_teachers: number; sessions: number; uploaded_tickets: number; processing_failures: number; storage_bytes: number; storage_free_bytes: number; api_health: string; database_health: string; ollama: { available: boolean; model: string; message: string }; recent_events: Array<{ id: number; event_type: string; created_at: string; detail: Record<string, unknown> }>; }

export default function AdminPage() {
  const [data, setData] = useState<Summary | null>(null); const [error, setError] = useState(false);
  useEffect(() => { void jsonOrThrow<Summary>("/api/admin/summary").then(setData).catch(() => setError(true)); }, []);
  return <div className="product-page"><section className="page-lead"><div><h2>Local system overview</h2><p>Account activity, classroom volume, processing health, and storage from this installation.</p></div><Link className="button secondary" href="/admin/users">Manage teachers</Link></section>{error ? <div className="notice error">Administrator data could not be loaded.</div> : null}
    <section className="metric-strip admin-metrics"><div><strong>{data?.total_teachers ?? "…"}</strong><span>Teachers</span></div><div><strong>{data?.sessions ?? "…"}</strong><span>Sessions</span></div><div><strong>{data?.uploaded_tickets ?? "…"}</strong><span>Uploaded tickets</span></div><div><strong>{data?.processing_failures ?? "…"}</strong><span>Processing failures</span></div><div><strong>{data ? `${(data.storage_bytes / 1_048_576).toFixed(1)} MB` : "…"}</strong><span>Storage used</span></div></section>
    <section className="admin-layout"><div className="surface"><h3>Service health</h3>{data ? <dl className="health-list"><div><dt>Ollama</dt><dd className={data.ollama.available ? "healthy" : "unhealthy"}>{data.ollama.available ? "Ready" : "Unavailable"}</dd></div><div><dt>API</dt><dd className="healthy">{data.api_health}</dd></div><div><dt>Database</dt><dd className="healthy">{data.database_health}</dd></div><div><dt>Free disk</dt><dd>{(data.storage_free_bytes / 1_073_741_824).toFixed(1)} GB</dd></div></dl> : <div className="skeleton-list"><i /><i /></div>}</div><div className="surface"><div className="section-title"><h3>Recent system events</h3><Link href="/admin/jobs">Processing jobs</Link></div>{data?.recent_events.length ? <div className="event-list">{data.recent_events.map((event) => <div key={event.id}><b>{event.event_type.replaceAll("_", " ")}</b><span>{new Date(event.created_at).toLocaleString()}</span></div>)}</div> : <div className="empty-state small"><p>No security or account events yet.</p></div>}</div></section>
  </div>;
}
