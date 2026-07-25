import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { saveAttachmentReview, lockAttachmentReview } from "@/lib/gov-agent/attachments/review";
import {
  getBindingCookie,
  refreshBindingCookie,
  checkOrigin,
  parseRequestBody,
} from "@/lib/gov-agent/http";

const saveReviewSchema = z.object({
  operation: z.string().min(1),
  fieldKeys: z.record(z.string(), z.array(z.string())),
  expectedReviewVersion: z.number().int().nonnegative(),
}).strict();

const lockReviewSchema = z.object({
  reviewVersion: z.number().int().nonnegative(),
  attachments: z.array(z.object({
    id: z.string().uuid(),
    checksum: z.string().length(64),
    fieldKey: z.string(),
  }).strict()).min(1),
}).strict();

let repo: any = null;

async function getRepo() {
  if (!repo) {
    const { AttachmentRepositoryImpl } = await import(
      "@/lib/gov-agent/attachments/repository"
    );
    repo = new AttachmentRepositoryImpl();
  }
  return repo;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    checkOrigin(request);
  } catch {
    return NextResponse.json({ error: "ORIGIN_REJECTED" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await parseRequestBody(request);
  } catch {
    return NextResponse.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }

  const parsed = saveReviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { conversationId } = await params;
  const r = await getRepo();

  try {
    const result = await saveAttachmentReview(r, {
      ...parsed.data,
      conversationId,
      bindingHash,
    });

    const response = NextResponse.json(result, { status: 200 });
    refreshBindingCookie(response, request);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "INTERNAL_ERROR";
    const status =
      message.startsWith("ATTACHMENT_NOT_FOUND") ||
      message.startsWith("ATTACHMENT_NOT_READY")
        ? 400
        : message === "VERSION_CONFLICT"
        ? 409
        : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    checkOrigin(request);
  } catch {
    return NextResponse.json({ error: "ORIGIN_REJECTED" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await parseRequestBody(request);
  } catch {
    return NextResponse.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }

  const parsed = lockReviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { conversationId } = await params;
  const r = await getRepo();

  try {
    await lockAttachmentReview(r, {
      ...parsed.data,
      conversationId,
      bindingHash,
    });

    const response = NextResponse.json({ status: "locked" }, { status: 200 });
    refreshBindingCookie(response, request);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "INTERNAL_ERROR";
    const status =
      message.startsWith("INVALID_CHECKSUM") || message === "NO_ATTACHMENTS"
        ? 400
        : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
