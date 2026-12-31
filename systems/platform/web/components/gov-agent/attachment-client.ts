import { z } from "zod";

const uploadIntentSchema = z.object({
  attachmentId: z.string(),
  uploadUrl: z
    .string()
    .refine(
      (value) =>
        value.startsWith("/api/gov-agent/conversations/") &&
        value.endsWith("/content") &&
        !value.includes("//"),
      "uploadUrl wajib melalui origin Platform",
    ),
  expiresAt: z.string().optional(),
});
const attachmentStatusSchema = z.object({
  transportState: z.string(),
  contextState: z.string(),
  failureCode: z.string().nullable(),
});

function readErrorCode(body: unknown): string | undefined {
  if (body !== null && typeof body === "object" && "error" in body) {
    return typeof body.error === "string" ? body.error : undefined;
  }
  return undefined;
}

export async function createUploadIntent(
  conversationId: string,
  file: File,
  idempotencyKey: string,
  options?: {
    purpose?: "chat" | "form_requirement" | undefined;
    formFieldKey?: string | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<{ attachmentId: string; uploadUrl: string }> {
  const res = await fetch(`/api/gov-agent/conversations/${conversationId}/attachments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      displayName: file.name,
      declaredMime: file.type || "application/octet-stream",
      declaredBytes: file.size,
      idempotencyKey,
      ...(options?.purpose && options.purpose !== "chat" ? { purpose: options.purpose } : {}),
      ...(options?.formFieldKey ? { formFieldKey: options.formFieldKey } : {}),
    }),
    credentials: "same-origin",
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as unknown;
    throw new Error(readErrorCode(body) ?? "CREATE_UPLOAD_INTENT_FAILED");
  }
  return uploadIntentSchema.parse(await res.json());
}

export function uploadFile(
  uploadUrl: string,
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const targetUrl =
      uploadUrl.startsWith("/api/gov-agent/conversations/") &&
      uploadUrl.endsWith("/content") &&
      !uploadUrl.includes("//")
        ? uploadUrl
        : null;
    if (targetUrl === null) {
      reject(new Error("UPLOAD_URL_FORBIDDEN"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", targetUrl);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`UPLOAD_FAILED: ${String(xhr.status)}`));
      }
    });

    xhr.addEventListener("error", () => {
      reject(new Error("UPLOAD_NETWORK_ERROR"));
    });

    xhr.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    });

    if (signal) {
      signal.addEventListener("abort", () => {
        xhr.abort();
      });
    }

    xhr.send(file);
  });
}

export async function finalizeUpload(
  conversationId: string,
  attachmentId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<AttachmentStatusResponse> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/finalize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey }),
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as unknown;
    throw new Error(readErrorCode(body) ?? "FINALIZE_UPLOAD_FAILED");
  }

  return waitUntilTransportReady(conversationId, attachmentId, signal);
}

export type AttachmentStatusResponse = {
  transportState: string;
  contextState: string;
  failureCode: string | null;
};

async function getAttachmentStatus(
  conversationId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<AttachmentStatusResponse> {
  const statusResponse = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}`,
    {
      credentials: "same-origin",
      cache: "no-store",
      ...(signal ? { signal } : {}),
    },
  );
  if (!statusResponse.ok) throw new Error("ATTACHMENT_STATUS_FAILED");
  return attachmentStatusSchema.parse(await statusResponse.json());
}

async function waitUntilTransportReady(
  conversationId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<AttachmentStatusResponse> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const status = await getAttachmentStatus(conversationId, attachmentId, signal);
    if (status.transportState === "ready") return status;
    if (status.transportState === "failed") {
      throw new Error(status.failureCode ?? "ATTACHMENT_PROCESSING_FAILED");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("ATTACHMENT_PROCESSING_TIMEOUT");
}

export async function waitUntilContextSettled(
  conversationId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<AttachmentStatusResponse> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const status = await getAttachmentStatus(conversationId, attachmentId, signal);
    if (status.transportState === "failed") {
      throw new Error(status.failureCode ?? "ATTACHMENT_PROCESSING_FAILED");
    }
    if (status.contextState !== "pending") return status;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("ATTACHMENT_PROCESSING_TIMEOUT");
}

export async function deleteAttachment(
  conversationId: string,
  attachmentId: string,
): Promise<void> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}`,
    { method: "DELETE", credentials: "same-origin" },
  );
  if (!res.ok && res.status !== 204) {
    throw new Error("DELETE_ATTACHMENT_FAILED");
  }
}

export async function retryAttachmentProcessing(
  conversationId: string,
  attachmentId: string,
): Promise<AttachmentStatusResponse> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/retry`,
    { method: "POST", credentials: "same-origin" },
  );
  if (!res.ok) {
    throw new Error("RETRY_ATTACHMENT_FAILED");
  }
  return waitUntilTransportReady(conversationId, attachmentId);
}
