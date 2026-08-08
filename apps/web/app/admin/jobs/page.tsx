"use client";

import { useEffect, useState } from "react";
import { jsonOrThrow } from "@/lib/product";

interface Job { id: number; ticket_id: number | null; stage: string; status: string; message: string | null; metadata: Record<string, unknown>; created_at: string; }
export default function JobsPage() {
  const [jobs, setJobs] = useState<Job[]>([]); const [error, setError] = useState(false); async function load() { try { setJobs(await jsonOrThrow<Job[]>("/api/admin/jobs")); } catch { setError(true); } } useEffect(() => { void load(); }, []);
  async function retry(ticketId: number) { try { await jsonOrThrow(`/api/admin/jobs/${ticketId}/retry`, { method: "POST" }); await load(); } catch { setError(true); } }
  return <div className="product-page"><section className="page-lead"><div><h2>Upload and AI jobs</h2><p>Recent pipeline stages, errors, retry actions, and measured metadata.</p></div><button className="button secondary" onClick={() => void load()}>Refresh</button></section>{error ? <div className="notice error">Job data or retry failed.</div> : null}<section className="surface job-table"><div className="table-head"><span>Ticket</span><span>Stage</span><span>Status</span><span>Time</span><span>Detail</span><span /></div>{jobs.length === 0 ? <div className="empty-state"><h3>No processing events yet</h3></div> : jobs.map((job) => <div className="table-row" key={job.id}><span>{job.ticket_id ?? "System"}</span><b>{job.stage}</b><span className={`state ${job.status.toLowerCase()}`}>{job.status}</span><span>{new Date(job.created_at).toLocaleString()}</span><small>{job.message ?? (job.metadata.latency_ms ? `${job.metadata.latency_ms} ms` : "No error")}</small><div>{job.ticket_id && job.status.toLowerCase() === "failed" ? <button onClick={() => void retry(job.ticket_id!)}>Retry</button> : null}</div></div>)}</section></div>;
}
