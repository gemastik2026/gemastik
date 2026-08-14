export type DocumentInput = { field_key: string; filename: string; mime_type: string; size_bytes: number };
export type Draft = { payload: Record<string, string>; documents: DocumentInput[] };

const baseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, { headers: { Accept: "application/json", "Content-Type": "application/json", ...(init?.headers ?? {}) }, ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "Permintaan belum dapat diproses");
  return body as T;
}

export function listServices<T>() { return request<T>("/api/services", { method: "GET" }); }
export function submitApplication<T>(serviceCode: string, draft: Draft) { const idempotencyKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`; return request<T>(`/api/public/applications/${encodeURIComponent(serviceCode)}`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify(draft) }); }
export function getApplicationStatus<T>(ticketNumber: string, verificationCode: string) { return request<T>("/api/public/status", { method: "POST", body: JSON.stringify({ ticket_number: ticketNumber, verification_code: verificationCode }) }); }
export function listOfficerApplications<T>(token: string) { return request<T>("/api/officer/applications", { method: "GET", headers: { Authorization: `Bearer ${token}` } }); }
export function decideApplication<T>(token: string, ticketNumber: string, status: "under_review" | "approved" | "rejected", reason: string) { return request<T>(`/api/officer/applications/${encodeURIComponent(ticketNumber)}/decision`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ status, reason }) }); }
