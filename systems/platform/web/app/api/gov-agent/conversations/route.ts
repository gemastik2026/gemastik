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

  const existingCookie = getBindingCookie(request);
  let bindingHash: string;
  let response: NextResponse;

  if (!existingCookie) {
    const { token, hash } = generateBindingToken();
    bindingHash = hash;
    const view = await svc.createConversation(bindingHash);
    response = NextResponse.json(view, { status: 201 });
    applyBindingCookie(response, token);
  } else {
    bindingHash = existingCookie;
    const view = await svc.createConversation(bindingHash);
    response = NextResponse.json(view, { status: 201 });
    refreshBindingCookie(response, request);
  }

  return response;
}
