/**
 * Bilingual capture guidance.
 *
 * PRD §2 requires that a rejected capture tells the teacher what to *do* about
 * it, in Urdu, not merely that something was wrong. Every rejection code and
 * every camera failure therefore has an instruction here, and the catalogue is
 * exhaustive by type — adding a code without a message will not compile.
 */

import type { RejectionCode } from "./types";
import type { CameraFailure } from "./permissions";

export interface Guidance {
  /** English, shown small. */
  en: string;
  /** Urdu, shown as the primary line. */
  ur: string;
}

export const REJECTION_GUIDANCE: Record<RejectionCode, Guidance> = {
  NO_TICKET: {
    en: "Point the camera at a ticket.",
    ur: "کیمرہ پرچے کی طرف کریں۔",
  },
  PARTIAL_TICKET: {
    en: "Show all four corner marks.",
    ur: "چاروں کونوں کے نشان دکھائیں۔",
  },
  MULTIPLE_TICKETS: {
    en: "One ticket at a time.",
    ur: "ایک وقت میں ایک پرچہ۔",
  },
  BATCH_REQUIRES_2: {
    en: "Batch mode needs 2 to 5 tickets.",
    ur: "بیچ موڈ میں ۲ سے ۵ پرچے رکھیں۔",
  },
  TOO_MANY_TICKETS: {
    en: "Remove tickets — no more than five.",
    ur: "کچھ پرچے ہٹائیں، زیادہ سے زیادہ پانچ رکھیں۔",
  },
  OVERLAPPING_TICKETS: {
    en: "Separate the papers so none overlap.",
    ur: "پرچے الگ کریں، کوئی پرچہ دوسرے پر نہ ہو۔",
  },
  TICKET_TOO_SMALL: {
    en: "Move closer so every ticket is large enough.",
    ur: "قریب آئیں تاکہ ہر پرچہ واضح اور بڑا ہو۔",
  },
  TOO_FAR: {
    en: "Move closer to the ticket.",
    ur: "پرچے کے قریب لائیں۔",
  },
  TOO_SKEWED: {
    en: "Hold the camera flat above the ticket.",
    ur: "کیمرہ پرچے کے اوپر سیدھا رکھیں۔",
  },
  QR_OBSCURED: {
    en: "Uncover the code square in the corner.",
    ur: "کونے میں موجود کوڈ کا خانہ کھلا رکھیں۔",
  },
  BLURRY: {
    en: "Hold still — the image is blurred.",
    ur: "ہاتھ ساکت رکھیں، تصویر دھندلی ہے۔",
  },
  TOO_DARK: {
    en: "More light needed.",
    ur: "روشنی بڑھائیں۔",
  },
  TOO_BRIGHT: {
    en: "Too bright — reduce the light.",
    ur: "روشنی بہت زیادہ ہے، کم کریں۔",
  },
  GLARE: {
    en: "Glare on the paper — tilt it slightly.",
    ur: "کاغذ پر چمک ہے، اسے ہلکا سا جھکائیں۔",
  },
  NOT_STEADY: {
    en: "Hold steady…",
    ur: "ساکت رکھیں…",
  },
  DUPLICATE: {
    en: "Already scanned.",
    ur: "یہ پرچہ پہلے سکین ہو چکا ہے۔",
  },
};

export const CAMERA_GUIDANCE: Record<CameraFailure, Guidance> = {
  unsupported: {
    en: "This browser cannot use the camera. Try Chrome or Safari.",
    ur: "یہ براؤزر کیمرہ استعمال نہیں کر سکتا۔ کروم یا سفاری آزمائیں۔",
  },
  "insecure-context": {
    en: "Open Samajh on localhost or over https — browsers block the camera otherwise.",
    ur: "سمجھ کو localhost یا https پر کھولیں، ورنہ براؤزر کیمرہ بند رکھتا ہے۔",
  },
  denied: {
    en: "Camera access was blocked. Enable it in your browser settings and reload.",
    ur: "کیمرے تک رسائی مسدود ہے۔ براؤزر کی ترتیبات میں اجازت دے کر صفحہ دوبارہ کھولیں۔",
  },
  "no-camera": {
    en: "No camera found on this device.",
    ur: "اس آلے پر کوئی کیمرہ نہیں ملا۔",
  },
  "camera-busy": {
    en: "The camera is in use by another app. Close it and try again.",
    ur: "کیمرہ کسی دوسری ایپ کے زیرِ استعمال ہے۔ اسے بند کر کے دوبارہ کوشش کریں۔",
  },
  "constraints-unsatisfiable": {
    en: "The requested camera is unavailable. Try another one.",
    ur: "مطلوبہ کیمرہ دستیاب نہیں۔ دوسرا آزمائیں۔",
  },
  "no-video-track": {
    en: "The camera opened but sent no video. Try another camera.",
    ur: "کیمرہ کھلا مگر ویڈیو نہیں آئی۔ دوسرا کیمرہ آزمائیں۔",
  },
  "stream-timeout": {
    en: "The camera did not start in time. Tap Retry, or close other apps using it.",
    ur: "کیمرہ وقت پر شروع نہ ہو سکا۔ دوبارہ کوشش کریں یا اسے استعمال کرنے والی دوسری ایپس بند کریں۔",
  },
  "playback-blocked": {
    en: "The browser blocked the preview. Tap Start camera again.",
    ur: "براؤزر نے پیش منظر روک دیا۔ دوبارہ ’کیمرہ شروع کریں‘ پر ٹیپ کریں۔",
  },
  "no-dimensions": {
    en: "The camera is running but sending an empty picture. Try another camera.",
    ur: "کیمرہ چل رہا ہے مگر تصویر خالی ہے۔ دوسرا کیمرہ آزمائیں۔",
  },
  unknown: {
    en: "The camera could not be started.",
    ur: "کیمرہ شروع نہیں ہو سکا۔",
  },
};

export const STATUS_GUIDANCE = {
  searching: { en: "Looking for a ticket…", ur: "پرچہ تلاش کیا جا رہا ہے…" },
  holdSteady: { en: "Hold steady…", ur: "ساکت رکھیں…" },
  capturing: { en: "Capturing…", ur: "تصویر لی جا رہی ہے…" },
  captured: { en: "Captured. Remove the ticket.", ur: "محفوظ ہو گیا۔ پرچہ ہٹائیں۔" },
  ready: { en: "Ready for the next ticket.", ur: "اگلے پرچے کے لیے تیار۔" },
} as const satisfies Record<string, Guidance>;

/**
 * The single instruction to show. Rejections are ranked, not concatenated: a
 * teacher acts on one thing at a time, and "too dark and blurry and crooked"
 * reads as a broken app rather than as advice.
 */
const PRIORITY: RejectionCode[] = [
  "TOO_MANY_TICKETS",
  "OVERLAPPING_TICKETS",
  "MULTIPLE_TICKETS",
  "BATCH_REQUIRES_2",
  "NO_TICKET",
  "PARTIAL_TICKET",
  "TOO_FAR",
  "TICKET_TOO_SMALL",
  "TOO_SKEWED",
  "TOO_DARK",
  "TOO_BRIGHT",
  "GLARE",
  "BLURRY",
  // Last, deliberately. A dim, smeared or badly angled frame also produces an
  // unreadable code, and "uncover the code" is useless advice when the real
  // problem is the light. This message is reserved for the case where framing,
  // exposure and focus are all fine and the code still cannot be resolved —
  // which does mean something is on top of it.
  "QR_OBSCURED",
  "DUPLICATE",
  "NOT_STEADY",
];

export function primaryRejection(codes: readonly RejectionCode[]): RejectionCode | null {
  for (const code of PRIORITY) {
    if (codes.includes(code)) return code;
  }
  return null;
}

export function guidanceFor(codes: readonly RejectionCode[]): Guidance {
  const code = primaryRejection(codes);
  return code ? REJECTION_GUIDANCE[code] : STATUS_GUIDANCE.ready;
}
