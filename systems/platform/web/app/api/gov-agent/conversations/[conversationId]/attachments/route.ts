import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { AttachmentService } from "@/lib/gov-agent/attachments/service";
import { AttachmentInspectionError } from "@/lib/gov-agent/attachments/inspection";
import { createUploadIntentSchema } from "@/lib/gov-agent/attachments/contracts";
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
  { params }: { params: Promise<{ conversationId: string }> },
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

  const parsed = createUploadIntentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { conversationId } = await params;
  let result;
  try {
    result = await svc.createUploadIntent({
      ...parsed.data,
      conversationId,
      bindingHash,
    });
  } catch (error) {
    if (error instanceof AttachmentInspectionError) {
      return NextResponse.json(
        { error: error.code },
        { status: error.code === "FILE_TOO_LARGE" ? 413 : 400 },
      );
    }

    console.error("gov-agent attachment upload intent failed", {
      conversationId,
      error,
    });
    return NextResponse.json({ error: "UPLOAD_INTENT_FAILED" }, { status: 500 });
  }

  const response = NextResponse.json(result, { status: 201 });
  refreshBindingCookie(response, request);
  return response;
}
