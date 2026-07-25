import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { GovAgentService } from "@/lib/gov-agent/service";
import {
  getBindingCookie,
  refreshBindingCookie,
} from "@/lib/gov-agent/http";

let service: GovAgentService | null = null;

async function getService(): Promise<GovAgentService> {
  if (!service) {
    const { GovAgentRepositoryImpl } = await import(
      "@/lib/gov-agent/repository"
    );
    const { GovAgentServiceImpl } = await import(
      "@/lib/gov-agent/service"
    );
    service = new GovAgentServiceImpl(new GovAgentRepositoryImpl());
  }
  return service;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { conversationId } = await params;
  const view = await svc.getConversation(conversationId, bindingHash);
  const response = NextResponse.json(view);
  refreshBindingCookie(response, request);
  return response;
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { conversationId } = await params;
  await svc.deleteConversation(conversationId, bindingHash);

  return new NextResponse(null, { status: 204 });
}
