"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/lib/i18n";
import { TicketPhotoUpload } from "@/components/TicketPhotoUpload";

interface Access { url: string; secure: boolean; camera_ready: boolean; connection: string; warning: string | null; }

export function ScannerAccess({ sessionId, onUploadComplete }: { sessionId: number; onUploadComplete?: () => void }) {
  const { language } = useLanguage(); const ur = language === "ur";
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    void fetch(`/api/scanner/access?session_id=${sessionId}`, { cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error(); setAccess(await response.json() as Access); })
      .catch(() => setError(true));
  }, [sessionId]);
  async function copy() {
    if (!access) return;
    await navigator.clipboard.writeText(access.url);
    setCopied(true); window.setTimeout(() => setCopied(false), 1600);
  }
  return (
    <section className="panel scanner-access" id="phone-scanner">
      <div className="section-heading"><div><span className="eyebrow">PHONE SCANNER</span><h2>{ur ? "فون سکینر کھولیں" : "Open Phone Scanner"}</h2></div><span className={`connection-badge ${access?.camera_ready ? "ready" : "warning"}`}><i />{access?.camera_ready ? (ur ? "کیمرہ تیار" : "Camera secure") : (ur ? "تصویر اپ لوڈ دستیاب" : "Upload available")}</span></div>
      {error ? <div className="notice error">{ur ? "سکینر لنک نہیں بن سکا۔" : "Scanner access could not be prepared."}</div> : null}
      {access ? <div className="scanner-access-grid">
        <div className="scanner-qr"><img src={`/api/scanner/qr?session_id=${sessionId}`} alt={ur ? "فون سکینر کا QR کوڈ" : "QR code for the phone scanner"} /><small>{ur ? "فون کے کیمرے سے QR سکین کریں" : "Scan with the phone camera"}</small></div>
        <div className="scanner-instructions"><h3>{ur ? "اسی مقامی نیٹ ورک پر" : "On the same local network"}</h3><ol><li>{ur ? "فون اور کمپیوٹر کو ایک Wi-Fi پر رکھیں۔" : "Put the phone and this computer on the same Wi-Fi."}</li><li>{ur ? "QR کھولیں اور اپنے استاد اکاؤنٹ سے لاگ ان کریں۔" : "Open the QR and sign in with your teacher account."}</li><li>{access.camera_ready ? (ur ? "کیمرے کی اجازت دیں، پھر ایک یا بیچ سکین کریں۔" : "Allow the camera, then scan one ticket or a 2–5 batch.") : (ur ? "قابل اعتماد HTTPS ترتیب تک Upload Ticket Photo استعمال کریں۔" : "Use Upload Ticket Photo until trusted local HTTPS is configured.")}</li></ol><code className="scanner-url">{access.url}</code><div className="row-actions"><a className="button secondary" href={access.url} target="_blank" rel="noreferrer">{ur ? "یہاں سکینر کھولیں" : "Open scanner here"}</a><button className="text-button" onClick={() => void copy()}>{copied ? (ur ? "کاپی ہو گیا" : "Copied") : (ur ? "لنک کاپی" : "Copy link")}</button></div>{access.warning ? <div className="privacy-warning"><b>{ur ? "حقیقی طالب علم ڈیٹا" : "Real student data"}</b><p>{ur ? "لائیو فون کیمرے کے لیے قابل اعتماد مقامی HTTPS درکار ہے۔ عوامی development tunnel سے طالب علم کی تصاویر نہ بھیجیں۔" : "Live phone camera requires trusted local HTTPS. Do not send student images through a public development tunnel."}</p></div> : null}</div>
        <TicketPhotoUpload sessionId={sessionId} onComplete={onUploadComplete} />
      </div> : <div className="skeleton-list"><i /><i /></div>}
    </section>
  );
}
