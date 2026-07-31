import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { AttachmentService } from "@/lib/gov-agent/attachments/service";
import {
  getBindingCookie,
  refreshBindingCookie,
} from "@/lib/gov-agent/http";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";
import {
  NATIVE_IMAGE_MIMES,
  PARSEABLE_DOCUMENT_MIMES,
} from "@/lib/gov-agent/attachments/service";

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

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; attachmentId: string }> },
) {
  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const { conversationId, attachmentId } = await params;
  const repository = new AttachmentRepositoryImpl();
  const attachment = await repository.loadOwnedAttachment({
    conversationId,
    attachmentId,
    bindingHash,
  });
  if (!attachment) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const mime = attachment.detectedMime ?? attachment.declaredMime;
  const transportState = attachment.state === "ready" || attachment.state === "attached_to_form"
    ? "ready"
    : attachment.state;
  let contextState: "pending" | "ready" | "failed" | "unavailable";
  let failureCode: string | null = transportState === "ready"
    ? null
    : attachment.safeFailureCode ?? null;

  if (NATIVE_IMAGE_MIMES.has(mime)) {
    contextState = "ready";
  } else if (PARSEABLE_DOCUMENT_MIMES.has(mime)) {
    const artifact = await repository.loadArtifact(attachmentId);
    contextState = artifact?.processingState === "ready"
      ? "ready"
      : artifact?.processingState === "failed"
        ? "failed"
        : "pending";
    if (contextState === "failed") {
      failureCode = artifact?.safeFailureCode ?? null;
    }
  } else {
    contextState = "unavailable";
  }

  const response = NextResponse.json({
    transportState,
    contextState,
    failureCode,
  });
  refreshBindingCookie(response, request);
  return response;
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; attachmentId: string }> },
) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { conversationId, attachmentId } = await params;
  await svc.deleteAttachment({
    conversationId,
    attachmentId,
    bindingHash,
  });

  const response = new NextResponse(null, { status: 204 });
  refreshBindingCookie(response, request);
  return response;
}
