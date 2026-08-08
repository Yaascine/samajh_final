"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LessonSummary, jsonOrThrow } from "@/lib/product";
import { useLanguage } from "@/lib/i18n";

export default function LessonsPage() {
  const { language } = useLanguage(); const ur = language === "ur"; const [lessons, setLessons] = useState<LessonSummary[]>([]); const [error, setError] = useState(false);
  useEffect(() => { void jsonOrThrow<LessonSummary[]>("/api/lessons").then(setLessons).catch(() => setError(true)); }, []);
  return <div className="product-page"><section className="page-lead"><div><h2>{ur ? "علاجی اسباق" : "Remedial lessons"}</h2><p>{ur ? "تصدیق شدہ کلاس روم ثبوت سے تیار کردہ اردو اور انگریزی سبق۔" : "Urdu and English reteach plans generated from confirmed classroom evidence."}</p></div></section>{error ? <div className="notice error">{ur ? "اسباق لوڈ نہیں ہوئے۔" : "Lessons could not be loaded."}</div> : null}{lessons.length === 0 ? <section className="surface empty-state"><h3>{ur ? "ابھی کوئی سبق نہیں" : "No lessons yet"}</h3><p>{ur ? "ایک سیشن کھولیں، جائزہ مکمل کریں، اور ریڈار کی تصدیق کریں۔" : "Open a session, complete review, and confirm its radar first."}</p><Link href="/sessions">{ur ? "سیشن دیکھیں" : "View sessions"}</Link></section> : <section className="lesson-index">{lessons.map((lesson) => <Link className="surface" href={`/sessions/${lesson.session_id}/lesson`} key={lesson.id}><div><span className="meta">{new Date(lesson.created_at).toLocaleDateString()} | {lesson.provider}</span><h3>{lesson.main_misconception.replaceAll("_", " ")}</h3></div><span className={`source ${lesson.is_fallback ? "fallback" : "local"}`}>{lesson.is_fallback ? (ur ? "تیار متبادل" : "Prepared fallback") : "Local Ollama"}</span></Link>)}</section>}</div>;
}
