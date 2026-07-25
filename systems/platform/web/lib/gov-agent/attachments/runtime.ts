import "server-only";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { decryptAttachmentObject } from "./crypto";
import { answerFromAttachments } from "./retrieval";
import { suggestFieldsFromAttachments, type FieldDescriptor } from "./extraction";

export type TurnAttachment = {
  id: string;
  state: "ready";
  displayName: string;
  detectedMime: string;
  byteSize: number;
  checksum: string;
};

export type AttachmentDocument = TurnAttachment & {
  bytes: Uint8Array;
};

function attachmentClient() {
  const env = serverEnv();
  return {
    env,
    client: new LightRagClient({
      baseUrl: env.LIGHTRAG_ADAPTER_URL,
      token: env.LIGHTRAG_SERVICE_TOKEN,
      signingSecret: env.LIGHTRAG_SIGNING_SECRET,
      timeoutMs: 120_000,
    }),
  };
}

export async function resolveTurnAttachments(input: {
  conversationId: string;
  bindingHash: string;
  attachmentIds: string[];
}): Promise<TurnAttachment[]> {
  const uniqueIds = [...new Set(input.attachmentIds)];
  if (uniqueIds.length === 0) return [];

  const supabase = createAdminSupabase();
  const { data: conversation, error: conversationError } = await supabase
    .from("agent_conversations")
    .select("id")
    .eq("id", input.conversationId)
    .eq("binding_hash", input.bindingHash)
    .maybeSingle();
  if (conversationError || !conversation) {
    throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
      code: "ATTACHMENT_SCOPE_VIOLATION",
    });
  }

  const { data, error } = await supabase
    .from("agent_attachments")
    .select("id,state,display_name,detected_mime,byte_size,checksum")
    .eq("conversation_id", input.conversationId)
    .in("id", uniqueIds);
  if (error || !data || data.length !== uniqueIds.length) {
    throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
      code: "ATTACHMENT_SCOPE_VIOLATION",
    });
  }

  const byId = new Map(data.map((row) => [row.id, row]));
  return uniqueIds.map((id) => {
    const row = byId.get(id);
    if (
      !row
      || row.state !== "ready"
      || !row.detected_mime
      || !/^[a-f0-9]{64}$/.test(row.checksum)
    ) {
      throw Object.assign(new Error("ATTACHMENT_NOT_READY"), {
        code: "ATTACHMENT_NOT_READY",
      });
    }
    return {
      id: row.id,
      state: "ready" as const,
      displayName: row.display_name,
      detectedMime: row.detected_mime,
      byteSize: row.byte_size,
      checksum: row.checksum,
    };
  });
}

export async function answerUsingTurnAttachments(input: {
  query: string;
  conversationId: string;
  attachments: TurnAttachment[];
  signal?: AbortSignal;
  onCitation(citation: {
    sourceId: string;
    title: string;
    location: Record<string, unknown>;
  }): void;
  onToken(delta: string): void;
}) {
  const { env, client } = attachmentClient();
  return answerFromAttachments({
    query: input.query,
    allowedAttachments: input.attachments,
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    conversationId: input.conversationId,
    client,
    signal: input.signal,
    onCitation: input.onCitation,
    onToken: input.onToken,
  });
}

export async function suggestTurnAttachmentFields(input: {
  conversationId: string;
  attachments: TurnAttachment[];
  fields: FieldDescriptor[];
  signal?: AbortSignal;
  vaultPut(fieldKey: string, value: string): Promise<string>;
}) {
  const { env, client } = attachmentClient();
  return suggestFieldsFromAttachments({
    allowedAttachments: input.attachments,
    fieldDescriptors: input.fields,
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    conversationId: input.conversationId,
    client,
    signal: input.signal,
    vaultPut: input.vaultPut,
  });
}

export async function loadAttachmentDocuments(input: {
  conversationId: string;
  attachmentIds: string[];
}): Promise<AttachmentDocument[]> {
  const uniqueIds = [...new Set(input.attachmentIds)];
  if (uniqueIds.length === 0) return [];
  const env = serverEnv();
  const key = new Uint8Array(Buffer.from(env.GOV_AGENT_ATTACHMENT_KEY, "base64"));
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("agent_attachments")
    .select(
      "id,state,display_name,detected_mime,byte_size,checksum,object_ref,object_iv,object_authentication_tag",
    )
    .eq("conversation_id", input.conversationId)
    .in("id", uniqueIds);
  if (error || !data || data.length !== uniqueIds.length) {
    throw new Error("ATTACHMENT_SCOPE_VIOLATION");
  }

  const byId = new Map(data.map((row) => [row.id, row]));
  const documents: AttachmentDocument[] = [];
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (
      !row
      || !new Set(["ready", "attached_to_form"]).has(row.state)
      || !row.detected_mime
      || !row.object_ref
      || !/^[a-f0-9]{64}$/.test(row.checksum)
    ) {
      throw new Error("ATTACHMENT_NOT_READY");
    }
    const { data: encryptedBlob, error: downloadError } = await supabase.storage
      .from("attachments")
      .download(row.object_ref);
    if (downloadError || !encryptedBlob) throw new Error("ATTACHMENT_DOWNLOAD_FAILED");

    const bytes = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(await encryptedBlob.arrayBuffer()),
        iv: Buffer.from(row.object_iv, "hex"),
        authenticationTag: Buffer.from(row.object_authentication_tag, "hex"),
      },
      key,
      {
        conversationId: input.conversationId,
        attachmentId: row.id,
        purpose: "original",
      },
    );
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== row.checksum || bytes.byteLength !== row.byte_size) {
      bytes.fill(0);
      throw new Error("ATTACHMENT_INTEGRITY_FAILED");
    }
    documents.push({
      id: row.id,
      state: "ready",
      displayName: row.display_name,
      detectedMime: row.detected_mime,
      byteSize: row.byte_size,
      checksum: row.checksum,
      bytes,
    });
  }
  return documents;
}
