import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { GovAgentService } from "@/lib/gov-agent/service";
import { turnRequestSchema } from "@/lib/gov-agent/contracts";
import {
  getBindingCookie,
  refreshBindingCookie,
  checkOrigin,
  getClientIp,
  parseRequestBody,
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

  const parsed = turnRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const clientIp = getClientIp(request) ?? "unknown";
  const correlationId = crypto.randomUUID();
  const signal = new AbortController().signal;

  const { conversationId } = await params;
  const stream = await svc.runTurn({
    conversationId,
    bindingHash,
    request: parsed.data,
    correlationId,
    signal,
  });

  const response = new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Correlation-Id": correlationId,
    },
  });
  refreshBindingCookie(response, request);
  return response;
}
