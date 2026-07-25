import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { consumeOpaqueReference } from "@/lib/gov-agent/attachments/opaque-reference";
import { decryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import type { AttachmentAad } from "@/lib/gov-agent/attachments/crypto";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";

function attachmentKey(): Uint8Array {
  const env = serverEnv();
  return new Uint8Array(Buffer.from(env.GOV_AGENT_ATTACHMENT_KEY, "base64"));
}

function hmacSecret(): Buffer {
  const env = serverEnv();
  return Buffer.from(env.GOV_AGENT_COOKIE_HASH_KEY, "base64");
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;

  if (!token) {
    return NextResponse.json({ error: "TOKEN_REQUIRED" }, { status: 400 });
  }

  const audience = request.headers.get("x-audience") ?? "internal-adapter";

  const payload = await consumeOpaqueReference({
    token,
    expectedAudience: audience,
    hmacSecret: hmacSecret(),
  });

  if (!payload) {
    return NextResponse.json({ error: "TOKEN_INVALID" }, { status: 401 });
  }

  try {
    const repo = new AttachmentRepositoryImpl();

    const attachment = await repo.loadOwnedAttachment({
      conversationId: payload.attachmentId,
      attachmentId: payload.attachmentId,
      bindingHash: payload.attachmentId,
    });

    if (!attachment) {
      return NextResponse.json({ error: "ATTACHMENT_NOT_FOUND" }, { status: 404 });
    }

    const objectRef = attachment.objectRef;
    if (!objectRef) {
      return NextResponse.json({ error: "NO_OBJECT_REF" }, { status: 404 });
    }

    const aad: AttachmentAad = {
      conversationId: payload.attachmentId,
      attachmentId: payload.attachmentId,
      purpose: "original",
    };

    const env = serverEnv();
    const supabase = await import("@supabase/supabase-js").then((m) =>
      m.createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      }),
    );

    const { data: fileData, error: downloadError } = await supabase
      .storage
      .from("attachments")
      .download(objectRef);

    if (downloadError || !fileData) {
      return NextResponse.json({ error: "DOWNLOAD_FAILED" }, { status: 502 });
    }

    const bytes = new Uint8Array(await fileData.arrayBuffer());
    const encrypted = {
      ciphertext: bytes,
      iv: new Uint8Array(12),
      authenticationTag: new Uint8Array(16),
    };

    let plaintext: Uint8Array | null = null;
    try {
      plaintext = decryptAttachmentObject(encrypted, attachmentKey(), aad);

      return new NextResponse(Buffer.from(plaintext).toString("base64"), {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "x-attachment-id": payload.attachmentId,
          "x-operation": payload.operation,
        },
      });
    } finally {
      if (plaintext) plaintext.fill(0);
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "INTERNAL_ERROR" },
      { status: 500 },
    );
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  return POST(request, { params });
}
