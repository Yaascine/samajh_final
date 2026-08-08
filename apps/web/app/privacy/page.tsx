"use client";

import Link from "next/link";
import { useLanguage } from "@/lib/i18n";

export default function PrivacyPage() {
  const { language } = useLanguage(); const ur = language === "ur";
  return <main className="page prose-page"><Link href="/">← Samajh</Link><h1>{ur ? "رازداری" : "Privacy"}</h1><div className="source-badge local-ai">{ur ? "تمام ڈیٹا مقامی" : "Local data only"}</div><h2>{ur ? "ہم کیا محفوظ کرتے ہیں" : "What Samajh stores"}</h2><p>{ur ? "گمنام پرچہ کوڈ، اختیاری نشست نمبر، تصاویر، اخذ شدہ متن، نتائج اور استاد کی تبدیلیوں کی تاریخ۔ طالب علم کا نام محفوظ نہیں ہوتا۔" : "Anonymous ticket codes, optional seat numbers, images, transcriptions, results, and teacher override history. Student names are never stored."}</p><h2>{ur ? "ڈیٹا کہاں جاتا ہے" : "Where data goes"}</h2><p>{ur ? "SQLite، تصاویر اور Ollama اسی Mac پر رہتے ہیں۔ کوئی تجزیاتی سروس یا کلاؤڈ AI نہیں۔" : "SQLite, images, and Ollama stay on this Mac. There are no analytics or cloud AI calls."}</p><h2>{ur ? "حذف" : "Retention"}</h2><p>{ur ? "طلبہ کی تصاویر ۳۰ دن کی مقامی برقرار رکھنے کی پالیسی کے تابع ہیں۔" : "Student images are subject to the configured 30-day local retention policy."}</p><h2>{ur ? "فون اور ٹنل" : "Phones and tunnels"}</h2><p>{ur ? "حقیقی طلبہ کی تصاویر عوامی development tunnel سے نہ بھیجیں۔ فون کے لیے مقامی LAN پر قابل اعتماد HTTPS سرٹیفکیٹ استعمال کریں۔" : "Do not send real student images through a public development tunnel. Use a trusted HTTPS certificate on the local LAN for phone capture."}</p></main>;
}
