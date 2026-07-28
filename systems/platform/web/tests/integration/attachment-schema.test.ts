import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import type { Database } from "@/lib/supabase/database.types";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID();
const globalAgentId = "00000000-0000-4000-8000-000000000001";

suite("attachment schema, RLS, and lifecycle", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const users: string[] = [];
  const institutions: string[] = [];
  const conversationIds: string[] = [];
  let institutionId = "";

  beforeAll(async () => {
    const email = `attachment-${suffix}@example.invalid`;
    const password = "Only-for-confirmed-development-42!";
    const { data: user, error: userError } = await admin!.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    if (userError) throw userError;
    users.push(user.user.id);
    await admin!.from("profiles").upsert({ id: user.user.id, email });

    const { data: institution, error: institutionError } = await admin!
      .from("institutions")
      .insert({
        name: `Attachment ${suffix}`,
        slug: `attachment-${suffix}`,
        created_by: user.user.id,
      })
      .select("id")
      .single();
    if (institutionError) throw institutionError;
    institutions.push(institution.id);
    institutionId = institution.id;

    await admin!.from("institution_members").insert({
      institution_id: institutionId, user_id: user.user.id, role: "institution_admin", status: "active",
    });

    for (let i = 0; i < 2; i++) {
      const bindingHash = crypto.randomUUID().replace(/-/g, "").repeat(2);
      const { data: conv, error: convError } = await admin!
        .from("agent_conversations")
        .insert({
          binding_hash: bindingHash,
          institution_id: institutionId,
          agent_id: globalAgentId,
          public_state: "active",
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        })
        .select("id")
        .single();
      if (convError || !conv) throw convError ?? new Error("Conversation missing");
      conversationIds.push(conv.id);
    }
  });

  afterAll(async () => {
    if (conversationIds.length) {
      for (const cid of conversationIds) {
        await admin!.from("agent_attachments").delete().eq("conversation_id", cid);
      }
    }
    for (const id of institutions) await admin!.from("institutions").delete().eq("id", id);
    for (const id of users) await admin!.auth.admin.deleteUser(id);
  });

  it("allows service_role to insert into agent_attachments", async () => {
    const { data, error } = await admin!
      .from("agent_attachments")
      .insert({
        conversation_id: conversationIds[0],
        display_name: "test.pdf",
        declared_mime: "application/pdf",
        byte_size: 1024,
        checksum: crypto.randomUUID().replace(/-/g, "").repeat(2),
        state: "uploading",
        object_ref: `attachments/${crypto.randomUUID()}/original`,
        object_iv: "000000000000000000000000",
        object_authentication_tag: "00000000000000000000000000000000",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
  });

  it("blocks anon read on agent_attachments", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const anon = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await anon.from("agent_attachments").select("id");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("blocks anon write on agent_attachments", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const anon = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await anon.from("agent_attachments").insert({
      conversation_id: conversationIds[0],
      display_name: "anon-test.pdf",
      declared_mime: "application/pdf",
      byte_size: 10,
      checksum: "0".repeat(64),
      state: "uploading",
      object_ref: "attachments/anon/original",
      object_iv: "000000000000000000000000",
      object_authentication_tag: "00000000000000000000000000000000",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(error).not.toBeNull();
  });

  it("cascades delete when conversation is removed", async () => {
    const { data: attachment, error: insertError } = await admin!
      .from("agent_attachments")
      .insert({
        conversation_id: conversationIds[1],
        display_name: "cascade-test.pdf",
        declared_mime: "text/plain",
        byte_size: 42,
      checksum: crypto.randomUUID().replace(/-/g, "").repeat(2),
        state: "ready",
        object_ref: `attachments/${crypto.randomUUID()}/original`,
        object_iv: "111111111111111111111111",
        object_authentication_tag: "11111111111111111111111111111111",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    expect(insertError).toBeNull();

    await admin!.from("agent_conversations").delete().eq("id", conversationIds[1]);

    const { data: remaining } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("id", attachment!.id)
      .maybeSingle();
    expect(remaining).toBeNull();
  });

  it("enforces equal session expiry on agent_attachments", async () => {
    const convId = conversationIds[0];
    const { data: conv } = await admin!
      .from("agent_conversations")
      .select("expires_at")
      .eq("id", convId)
      .single();
    expect(conv).not.toBeNull();

    const { data: atts } = await admin!
      .from("agent_attachments")
      .select("expires_at")
      .eq("conversation_id", convId);
    expect(atts).not.toBeNull();
    for (const att of atts!) {
      expect(Math.abs(
        new Date(att.expires_at).getTime() - new Date(conv!.expires_at).getTime(),
      )).toBeLessThan(1_000);
    }
  });

  it("allows one pending artifact without encrypted artifact fields", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .insert({
        conversation_id: conversationIds[0],
        display_name: "artifact-parent.pdf",
        declared_mime: "application/pdf",
        byte_size: 2048,
        checksum: crypto.randomUUID().replace(/-/g, "").repeat(2),
        state: "processing",
        object_ref: `attachments/${crypto.randomUUID()}/original`,
        object_iv: "222222222222222222222222",
        object_authentication_tag: "22222222222222222222222222222222",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    expect(attachment).not.toBeNull();

    const { data, error } = await admin!
      .from("agent_attachment_artifacts")
      .insert({
        attachment_id: attachment!.id,
        processing_state: "pending",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select(
        "id, parser_version, encrypted_artifact_ref, artifact_iv, artifact_authentication_tag, retrieval_namespace",
      )
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
    expect(data).toMatchObject({
      parser_version: null,
      encrypted_artifact_ref: null,
      artifact_iv: null,
      artifact_authentication_tag: null,
      retrieval_namespace: null,
    });

    const { error: duplicateError } = await admin!
      .from("agent_attachment_artifacts")
      .insert({
        attachment_id: attachment!.id,
        processing_state: "pending",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(duplicateError?.code).toBe("23505");
  });

  it("inserts into agent_attachment_links via service_role", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const { data: message } = await admin!
      .from("agent_messages")
      .insert({
        conversation_id: conversationIds[0],
        content: "Please upload the file",
        role: "assistant",
        status: "committed",
        ordinal: 1,
      })
      .select("id")
      .single();
    expect(message).not.toBeNull();

    const { data, error } = await admin!
      .from("agent_attachment_links")
      .insert({
        conversation_id: conversationIds[0],
        attachment_id: attachment.id,
        message_id: message!.id,
        operation: "upload_request",
        field_key: "attachment",
        created_at: new Date().toISOString(),
      })
      .select(
        "id, conversation_id, review_version, locked_at, locked_checksum, invalidated_at",
      )
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
    expect(data).toMatchObject({
      conversation_id: conversationIds[0],
      review_version: 0,
      locked_at: null,
      locked_checksum: null,
      invalidated_at: null,
    });
  });

  it("contains no legacy attached_to_form originals after migration", async () => {
    const { count, error } = await admin!
      .from("agent_attachments")
      .select("id", { count: "exact", head: true })
      .eq("state", "attached_to_form");

    expect(error).toBeNull();
    expect(count).toBe(0);
  });

  it("inserts into agent_attachment_deliveries via service_role", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const idempotencyKey = crypto.randomUUID();
    const { data, error } = await admin!
      .from("agent_attachment_deliveries")
      .insert({
        attachment_id: attachment.id,
        operation: "ppid_submit",
        published_version_id: crypto.randomUUID(),
        idempotency_key: idempotencyKey,
        transfer_mode: "json_post",
        status: "pending",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
  });

  it("rejects duplicate idempotency_key on agent_attachment_deliveries", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const idempotencyKey = crypto.randomUUID();
    const { error: firstError } = await admin!
      .from("agent_attachment_deliveries")
      .insert({
        attachment_id: attachment.id,
        operation: "ppid_submit",
        published_version_id: crypto.randomUUID(),
        idempotency_key: idempotencyKey,
        transfer_mode: "json_post",
        status: "pending",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(firstError).toBeNull();

    const { error: secondError } = await admin!
      .from("agent_attachment_deliveries")
      .insert({
        attachment_id: attachment.id,
        operation: "ppid_submit",
        published_version_id: crypto.randomUUID(),
        idempotency_key: idempotencyKey,
        transfer_mode: "json_post",
        status: "pending",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(secondError).not.toBeNull();
  });

  it("inserts into agent_attachment_jobs via service_role", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const { data, error } = await admin!
      .from("agent_attachment_jobs")
      .insert({
        attachment_id: attachment.id,
        job_kind: "virus_scan",
        idempotency_key: crypto.randomUUID(),
        status: "pending",
        attempt: 0,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
  });

  it("inserts into agent_attachment_actions via service_role", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const { data, error } = await admin!
      .from("agent_attachment_actions")
      .insert({
        attachment_id: attachment.id,
        action: "submit_confirmed",
        idempotency_key: crypto.randomUUID(),
        request_hash: crypto.randomUUID().replace(/-/g, ""),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
  });

  it("rejects duplicate idempotency_key on agent_attachment_actions", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("conversation_id", conversationIds[0])
      .limit(1)
      .maybeSingle();
    if (!attachment) return;

    const idempotencyKey = crypto.randomUUID();
    const { error: firstError } = await admin!
      .from("agent_attachment_actions")
      .insert({
        attachment_id: attachment.id,
        action: "submit_confirmed",
        idempotency_key: idempotencyKey,
        request_hash: crypto.randomUUID().replace(/-/g, ""),
      });
    expect(firstError).toBeNull();

    const { error: secondError } = await admin!
      .from("agent_attachment_actions")
      .insert({
        attachment_id: attachment.id,
        action: "submit_confirmed",
        idempotency_key: idempotencyKey,
        request_hash: crypto.randomUUID().replace(/-/g, ""),
      });
    expect(secondError).not.toBeNull();
  });
});
