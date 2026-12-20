import type { FormDraftView } from "./form-types";

async function readBody(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

function errorCode(body: unknown): string {
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return "REQUEST_FAILED";
}

export type FormResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string; details?: unknown | undefined };

export async function openForm(conversationId: string): Promise<FormResult<FormDraftView>> {
  const res = await fetch(`/api/gov-agent/conversations/${conversationId}/drafts`, {
    method: "POST",
    credentials: "same-origin",
  });
  const body = await readBody(res);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      code: errorCode(body),
      details:
        body && typeof body === "object"
          ? (body as { details?: unknown | undefined }).details
          : null,
    };
  }
  return { ok: true, data: body as FormDraftView };
}

export async function getForm(
  conversationId: string,
  draftId: string,
): Promise<FormResult<FormDraftView>> {
  const res = await fetch(`/api/gov-agent/conversations/${conversationId}/drafts/${draftId}`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  const body = await readBody(res);
  if (!res.ok) {
    return { ok: false, status: res.status, code: errorCode(body) };
  }
  return { ok: true, data: body as FormDraftView };
}

export async function patchForm(input: {
  conversationId: string;
  draftId: string;
  baseRevision: number;
  changeId: string;
  changes: Array<{ fieldKey: string; value: string | number | boolean | null }>;
  documents: Array<{ fieldKey: string; attachmentId: string | null }>;
}): Promise<FormResult<FormDraftView>> {
  const res = await fetch(
    `/api/gov-agent/conversations/${input.conversationId}/drafts/${input.draftId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        baseRevision: input.baseRevision,
        changeId: input.changeId,
        changes: input.changes,
        documents: input.documents,
      }),
    },
  );
  const body = await readBody(res);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      code: errorCode(body),
      details:
        body && typeof body === "object"
          ? (body as { details?: unknown | undefined }).details
          : null,
    };
  }
  return { ok: true, data: body as FormDraftView };
}

export type FormSubmitResult =
  | {
      ok: true;
      status: "invalid";
      revision: number;
      errors: Array<{ fieldKey: string; messages: string[] }>;
    }
  | { ok: true; status: "submitted" | "unknown"; ticketNumber?: string | undefined }
  | { ok: false; status: number; code: string };

export async function submitForm(input: {
  conversationId: string;
  draftId: string;
  baseRevision: number;
}): Promise<FormSubmitResult> {
  const res = await fetch(
    `/api/gov-agent/conversations/${input.conversationId}/drafts/${input.draftId}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ baseRevision: input.baseRevision }),
    },
  );
  const body = await readBody(res);
  if (!res.ok) {
    return { ok: false, status: res.status, code: errorCode(body) };
  }
  return {
    ok: true,
    ...(body as { status: "invalid" | "submitted" | "unknown" }),
  } as FormSubmitResult;
}

export async function consentFormDocument(input: {
  conversationId: string;
  draftId: string;
  fieldKey: string;
  purpose: string;
}): Promise<FormResult<{ fieldKey: string; status: string; displayName: string }>> {
  const res = await fetch(
    `/api/gov-agent/conversations/${input.conversationId}/drafts/${input.draftId}/documents/${input.fieldKey}/consent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ purpose: input.purpose }),
    },
  );
  const body = await readBody(res);
  if (!res.ok) return { ok: false, status: res.status, code: errorCode(body) };
  return { ok: true, data: body as { fieldKey: string; status: string; displayName: string } };
}
