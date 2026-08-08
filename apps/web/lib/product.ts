export interface SessionSummary {
  id: number;
  class_id: number;
  class_name: string | null;
  expected_ticket_count: number;
  capture_mode: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  archived_at: string | null;
  template_id: string;
}
export interface ClassSummary { id: number; name: string; grade: number; }
export interface ProcessStatus { total: number; received: number; processing: number; processed: number; needs_review: number; failed: number; excluded: number; }
export interface RadarSummary { tickets_captured: number; tickets_processed: number; results_confirmed: number; needs_review_count: number; largest_misconception_share: number; slices: Array<{ category: string; label_en: string; label_ur: string; count: number; share: number; is_misconception: boolean; }>; }
export interface LessonSummary { id: number; session_id: number; main_misconception: string; provider: string; is_fallback: boolean; created_at: string; lesson: Record<string, unknown>; }

export async function jsonOrThrow<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "same-origin", ...init });
  if (!response.ok) throw new Error(`${response.status}`);
  return response.json() as Promise<T>;
}
