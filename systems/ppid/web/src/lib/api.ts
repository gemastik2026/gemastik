export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export const AUTH_UNAUTHORIZED_EVENT = "ppid:auth-unauthorized";

function notifyUnauthorized(response: Response): void {
  if (response.status === 401) {
    window.dispatchEvent(new Event(AUTH_UNAUTHORIZED_EVENT));
  }
}

function errorMessageFrom(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const detail =
    "detail" in value && typeof value["detail"] === "string" ? value["detail"] : undefined;
  if (detail) return detail;
  if ("detail" in value && Array.isArray(value["detail"])) {
    const messages = value["detail"].flatMap((item: unknown) => {
      if (typeof item !== "object" || item === null || !("msg" in item)) return [];
      return typeof item["msg"] === "string" ? [item["msg"]] : [];
    });
    if (messages.length > 0) return messages.join("; ");
  }
  if ("message" in value && typeof value["message"] === "string") return value["message"];
  return undefined;
}

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    const message = errorMessageFrom(data);
    if (message) return message;
  } catch {}

  if (response.status === 401) return "Sesi Anda berakhir. Silakan masuk kembali.";
  if (response.status === 403) return "Anda tidak memiliki akses ke tindakan ini.";
  if (response.status === 404) return "Data yang diminta tidak ditemukan.";
  return "Terjadi kesalahan pada layanan. Silakan coba lagi.";
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!response.ok) {
    notifyUnauthorized(response);
    throw new ApiError(await getErrorMessage(response), response.status);
  }

  if (response.status === 204) return undefined;
  const data: unknown = await response.json();
  return data;
}

function getDownloadName(response: Response, fallback: string): string {
  const disposition = response.headers.get("content-disposition");
  if (!disposition) return fallback;
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  return disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? fallback;
}

export async function downloadFile(
  path: string,
  fallbackName: string,
  init: RequestInit = {},
): Promise<void> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    notifyUnauthorized(response);
    throw new ApiError(await getErrorMessage(response), response.status);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = getDownloadName(response, fallbackName);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function formatDate(
  value: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    ...(options ?? {
      day: "2-digit",
      month: "long",
      year: "numeric",
    }),
  }).format(date);
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 KB";
  if (size < 1024 * 1024) return `${String(Math.ceil(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
