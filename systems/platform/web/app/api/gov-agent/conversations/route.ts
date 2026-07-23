import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { GovAgentService } from "@/lib/gov-agent/service";
import {
  getBindingCookie,
  setBindingCookie,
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

  const bindingHash =
    getBindingCookie(request) ?? setBindingCookie(NextResponse.next());

  const view = await svc.createConversation(bindingHash);

  const response = NextResponse.json(view, { status: 201 });

  if (!getBindingCookie(request)) {
    setBindingCookie(response);
  }

  return response;
}
