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

type ErrorBody = {
  detail?: string | Array<{ msg?: string }>;
  message?: string;
};

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as ErrorBody;
    if (typeof data.detail === "string") return data.detail;
    if (Array.isArray(data.detail)) {
      const messages = data.detail.flatMap((item) => item.msg ?? []);
      if (messages.length > 0) return messages.join("; ");
    }
    if (data.message) return data.message;
  } catch {
    // Respons error tidak selalu berupa JSON.
  }

  if (response.status === 401) return "Sesi Anda berakhir. Silakan masuk kembali.";
  if (response.status === 403) return "Anda tidak memiliki akses ke tindakan ini.";
  if (response.status === 404) return "Data yang diminta tidak ditemukan.";
  return "Terjadi kesalahan pada layanan. Silakan coba lagi.";
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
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

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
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
