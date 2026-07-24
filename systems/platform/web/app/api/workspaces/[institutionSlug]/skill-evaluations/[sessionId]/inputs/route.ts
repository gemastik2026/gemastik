import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";

function getClient() {
  return new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });
}

const MAX_UPLOAD_BYTES = 20_971_520;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sessionId: string }> },
) {
  const { institutionSlug, sessionId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  if (!z.string().uuid().safeParse(sessionId).success) {
    return NextResponse.json({ error: "INVALID_SESSION_ID" }, { status: 400 });
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "PAYLOAD_TOO_LARGE" }, { status: 413 });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    return NextResponse.json({ error: "UNSUPPORTED_MEDIA_TYPE" }, { status: 415 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "FILE_REQUIRED" }, { status: 400 });
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "FILE_TOO_LARGE" }, { status: 413 });
    }

    const buffer = new Uint8Array(await file.arrayBuffer());

    const client = getClient();
    const result = await client.uploadInput(
      membership.institutionId,
      sessionId,
      file.name,
      buffer,
    );

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
