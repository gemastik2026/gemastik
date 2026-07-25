import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { AttachmentService } from "@/lib/gov-agent/attachments/service";
import {
  getBindingCookie,
  refreshBindingCookie,
} from "@/lib/gov-agent/http";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";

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
  const attachment = await new AttachmentRepositoryImpl().loadOwnedAttachment({
    conversationId,
    attachmentId,
    bindingHash,
  });
  if (!attachment) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const response = NextResponse.json({
    state: attachment.state,
    failureCode: attachment.safeFailureCode ?? null,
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
