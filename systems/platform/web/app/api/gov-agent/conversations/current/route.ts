import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { GovAgentService } from "@/lib/gov-agent/service";
import {
  getBindingCookie,
  generateBindingToken,
  applyBindingCookie,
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

export async function POST(request: NextRequest) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);

  if (!bindingHash) {
    const { token, hash: newHash } = generateBindingToken();
    const view = await svc.newConversation(newHash);

    const response = NextResponse.json(view, { status: 201 });
    applyBindingCookie(response, token);
    return response;
  }

  const view = await svc.resumeConversation(bindingHash);

  const response = NextResponse.json(view, { status: 200 });
  refreshBindingCookie(response, request);
  return response;
}

export async function GET(request: NextRequest) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const view = await svc.resumeConversation(bindingHash);

  const response = NextResponse.json(view);
  refreshBindingCookie(response, request);
  return response;
}

export async function DELETE(request: NextRequest) {
  const svc = await getService();

  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const view = await svc.newConversation(bindingHash);

  const response = NextResponse.json(view, { status: 200 });
  return response;
}
