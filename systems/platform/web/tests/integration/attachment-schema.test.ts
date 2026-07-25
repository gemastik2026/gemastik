import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import type { Database } from "@/lib/supabase/database.types";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID();

suite("attachment schema, RLS, and lifecycle", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const users: string[] = [];
  const institutions: string[] = [];
  const conversationIds: string[] = [];
  let institutionId = "";
  let agentId = "";

  beforeAll(async () => {
    const email = `attachment-${suffix}@example.invalid`;
    const password = "Only-for-confirmed-development-42!";
    const { data: user, error: userError } = await admin!.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    if (userError) throw userError;
    users.push(user.user.id);
    await admin!.from("profiles").upsert({ id: user.user.id, email });

    const { data: institution, error: instError } = await admin!
      .from("institutions")
      .insert({ name: `Attachment ${suffix}`, slug: `attachment-${suffix}`, created_by: user.user.id })
      .select("id")
      .single();
    if (instError || !institution) throw instError ?? new Error("Institution missing");
    institutions.push(institution.id);
    institutionId = institution.id;

    await admin!.from("institution_members").insert({
      institution_id: institutionId, user_id: user.user.id, role: "institution_admin", status: "active",
    });

    const { data: agent, error: agentError } = await admin!
      .from("agents")
      .insert({ institution_id: institutionId, name: `Attachment Agent ${suffix}`, created_by: user.user.id, updated_by: user.user.id })
      .select("id")
      .single();
    if (agentError || !agent) throw agentError ?? new Error("Agent missing");
    agentId = agent.id;

    const { data: version, error: verError } = await admin!
      .from("agent_versions")
      .insert({ agent_id: agentId, institution_id: institutionId, version_number: 1, published_by: user.user.id, snapshot: {} })
      .select("id")
      .single();
    if (verError || !version) throw verError ?? new Error("Version missing");

    for (let i = 0; i < 2; i++) {
      const binding = `attachment-binding-${i}-${suffix}`;
      const { data: conv, error: convError } = await admin!.rpc(
        "resume_or_create_agent_conversation",
        {
          binding_hash: binding,
          institution_id: institutionId,
          agent_id: agentId,
          agent_version_id: version.id,
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ).single();
      if (convError || !conv) throw convError ?? new Error("Conversation missing");
      conversationIds.push(conv.id as string);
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
        checksum: crypto.randomUUID().replace(/-/g, ""),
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
    const { data } = await anon.from("agent_attachments").select("id");
    expect(data).toEqual([]);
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
      checksum: "00000000000000000000000000000000",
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
        checksum: crypto.randomUUID().replace(/-/g, ""),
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
      expect(new Date(att.expires_at).getTime()).toBe(new Date(conv!.expires_at).getTime());
    }
  });

  it("inserts into agent_attachment_artifacts via service_role", async () => {
    const { data: attachment } = await admin!
      .from("agent_attachments")
      .insert({
        conversation_id: conversationIds[0],
        display_name: "artifact-parent.pdf",
        declared_mime: "application/pdf",
        byte_size: 2048,
        checksum: crypto.randomUUID().replace(/-/g, ""),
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
        parser_version: "pdf-box/v1",
        encrypted_artifact_ref: `artifacts/${crypto.randomUUID()}`,
        artifact_iv: "333333333333333333333333",
        artifact_authentication_tag: "33333333333333333333333333333333",
        retrieval_namespace: "conv/" + conversationIds[0],
        processing_state: "pending",
        location_summary: "page 1 of test",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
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
        attachment_id: attachment.id,
        message_id: message!.id,
        operation: "upload_request",
        field_key: "attachment",
        created_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    expect(data?.id).toBeDefined();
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
