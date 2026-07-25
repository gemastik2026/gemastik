import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { AttachmentService } from "@/lib/gov-agent/attachments/service";
import {
  getBindingCookie,
  refreshBindingCookie,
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
