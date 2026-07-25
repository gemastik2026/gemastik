export async function createUploadIntent(
  conversationId: string,
  file: File,
  idempotencyKey: string,
): Promise<{ attachmentId: string; uploadUrl: string }> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: file.name,
        declaredMime: file.type || "application/octet-stream",
        declaredBytes: file.size,
        idempotencyKey,
      }),
      credentials: "same-origin",
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? "CREATE_UPLOAD_INTENT_FAILED");
  }
  return res.json();
}

export function uploadFile(
  uploadUrl: string,
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl);

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`UPLOAD_FAILED: ${xhr.status}`));
      }
    });

    xhr.addEventListener("error", () => {
      reject(new Error("UPLOAD_NETWORK_ERROR"));
    });

    xhr.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    });

    if (signal) {
      signal.addEventListener("abort", () => xhr.abort());
    }

    xhr.send(file);
  });
}

export async function finalizeUpload(
  conversationId: string,
  attachmentId: string,
  idempotencyKey: string,
): Promise<void> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/finalize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey }),
      credentials: "same-origin",
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? "FINALIZE_UPLOAD_FAILED");
  }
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
): Promise<void> {
  const res = await fetch(
    `/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/retry`,
    { method: "POST", credentials: "same-origin" },
  );
  if (!res.ok) {
    throw new Error("RETRY_ATTACHMENT_FAILED");
  }
}
