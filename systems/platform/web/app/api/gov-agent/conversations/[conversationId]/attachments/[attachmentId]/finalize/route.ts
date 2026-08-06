import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { AttachmentService } from "@/lib/gov-agent/attachments/service";
import { finalizeUploadSchema } from "@/lib/gov-agent/attachments/contracts";
import { AttachmentInspectionError } from "@/lib/gov-agent/attachments/inspection";
import {
  getBindingCookie,
  refreshBindingCookie,
  checkOrigin,
  parseRequestBody,
} from "@/lib/gov-agent/http";

let service: AttachmentService | null = null;

async function getService(): Promise<AttachmentService> {
  if (!service) {
    const { AttachmentRepositoryImpl } = await import(
      "@/lib/gov-agent/attachments/repository"
    );
    const { AttachmentServiceImpl } = await import(
      "@/lib/gov-agent/attachments/service"
    );
    service = new AttachmentServiceImpl(new AttachmentRepositoryImpl());
  }
  return service;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; attachmentId: string }> },
) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    checkOrigin(request);
  } catch {
    return NextResponse.json(
      { error: "ORIGIN_REJECTED" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await parseRequestBody(request);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "INVALID_REQUEST";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const parsed = finalizeUploadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { conversationId, attachmentId } = await params;
  try {
    await svc.finalizeUpload({
      conversationId,
      attachmentId,
      bindingHash,
      idempotencyKey: parsed.data.idempotencyKey,
    });
  } catch (error) {
    if (error instanceof AttachmentInspectionError) {
      return NextResponse.json(
        { error: error.code },
        { status: error.code === "FILE_TOO_LARGE" ? 413 : 422 },
      );
    }

    console.error("gov-agent attachment finalization failed", {
      conversationId,
      attachmentId,
      error,
    });
    return NextResponse.json({ error: "FINALIZE_UPLOAD_FAILED" }, { status: 500 });
  }

  const response = NextResponse.json({ status: "ok" });
  refreshBindingCookie(response, request);
  return response;
}
