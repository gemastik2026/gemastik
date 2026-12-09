export type AdminUser = { id: string; username: string };
export type Summary = {
  total: number;
  queued: number;
  under_review: number;
  approved: number;
  rejected: number;
};
export type ApplicationListItem = {
  ticket_number: string;
  service_code: string;
  applicant: string;
  status: string;
  created_at: string;
  updated_at: string;
};
export type ApplicationPage = {
  items: ApplicationListItem[];
  total: number;
  page: number;
  page_size: number;
};
export type ApplicationEvent = {
  status: string;
  reason: string;
  created_at: string;
  actor_admin_id?: string | null;
};
export type ApplicationDetail = ApplicationListItem & {
  payload: Record<string, unknown>;
  documents: Array<{
    field_key: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    document_id?: string;
  }>;
  events: ApplicationEvent[];
  admin_context?: AdminUser;
};

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const baseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";
export const AUTH_UNAUTHORIZED_EVENT = "institution-auth-unauthorized";

function mutationHeaders(): HeadersInit {
  const headers: Record<string, string> = {};
  if (typeof window !== "undefined") headers.Origin = window.location.origin;
  return headers;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...init, credentials: "include", headers });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
    const detail =
      body && typeof body === "object" && "detail" in body
        ? (body as { detail?: unknown }).detail
        : undefined;
    const message =
      typeof detail === "string"
        ? detail
        : response.status === 401
          ? "Sesi tidak valid atau telah berakhir"
          : response.status === 409
            ? "Status pengajuan telah berubah"
            : response.status === 422
              ? "Data belum memenuhi validasi"
              : "Permintaan belum dapat diproses";
    throw new ApiError(response.status, message, detail);
  }
  return body as T;
}

export function login(username: string, password: string) {
  return request<AdminUser>("/api/auth/login", {
    method: "POST",
    headers: mutationHeaders(),
    body: JSON.stringify({ username, password }),
  });
}
export function logout() {
  return request<{ message: string }>("/api/auth/logout", {
    method: "POST",
    headers: mutationHeaders(),
  });
}
export function getCurrentAdmin() {
  return request<AdminUser>("/api/auth/me");
}
export function getDashboardSummary() {
  return request<Summary>("/api/admin/dashboard/summary");
}

export function listApplications(
  params: {
    status?: string;
    serviceCode?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {},
) {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.serviceCode) query.set("service_code", params.serviceCode);
  if (params.search) query.set("search", params.search);
  query.set("page", String(params.page ?? 1));
  query.set("page_size", String(params.pageSize ?? 25));
  return request<ApplicationPage>(`/api/admin/applications?${query.toString()}`);
}

export function getApplication(ticketNumber: string) {
  return request<ApplicationDetail>(`/api/admin/applications/${encodeURIComponent(ticketNumber)}`);
}
export async function downloadApplicationDocument(
  ticketNumber: string,
  documentId: string,
  filename: string,
): Promise<void> {
  const response = await fetch(
    `${baseUrl}/api/admin/applications/${encodeURIComponent(ticketNumber)}/documents/${encodeURIComponent(documentId)}`,
    { method: "GET", credentials: "include", headers: { Accept: "application/octet-stream" } },
  );
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => ({}));
    if (response.status === 401 && typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
    const detail =
      body && typeof body === "object" && "detail" in body
        ? (body as { detail?: unknown }).detail
        : undefined;
    const message =
      typeof detail === "string"
        ? detail
        : response.status === 401
          ? "Sesi tidak valid atau telah berakhir"
          : "Berkas belum dapat diunduh";
    throw new ApiError(response.status, message, detail);
  }
  const objectUrl = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 0);
}
export function decideApplication(
  ticketNumber: string,
  status: "under_review" | "approved" | "rejected",
  reason: string,
) {
  return request<ApplicationDetail>(
    `/api/admin/applications/${encodeURIComponent(ticketNumber)}/decision`,
    { method: "POST", headers: mutationHeaders(), body: JSON.stringify({ status, reason }) },
  );
}
