import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import type { Database } from "@/lib/supabase/database.types";
import { purgeExpiredSessionAttachments } from "@/lib/gov-agent/attachments/cleanup";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

suite("attachment purge", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const users: string[] = [];
  const institutions: string[] = [];
  let institutionId = "";

  beforeAll(async () => {
    const email = `purge-${suffix}@example.invalid`;
    const password = "Only-for-confirmed-development-42!";
    const { data: user, error: userError } = await admin!.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    if (userError) throw userError;
    users.push(user.user.id);
    await admin!.from("profiles").upsert({ id: user.user.id, email });

    const { data: institution, error: instError } = await admin!
      .from("institutions")
      .insert({ name: `Purge ${suffix}`, slug: `purge-${suffix}`, created_by: user.user.id })
      .select("id")
      .single();
    if (instError || !institution) throw instError ?? new Error("Institution missing");
    institutions.push(institution.id);
    institutionId = institution.id;

    await admin!.from("institution_members").insert({
      institution_id: institutionId, user_id: user.user.id, role: "institution_admin", status: "active",
    });

  });

  afterAll(async () => {
    for (const id of institutions) await admin!.from("institutions").delete().eq("id", id);
    for (const id of users) await admin!.auth.admin.deleteUser(id);
  });

  it("purges expired session attachments", async () => {
    const now = new Date();
    const expiredAt = new Date(now.getTime() - 86_400_000);

    const { data: binding } = await admin!.rpc("resume_or_create_agent_conversation", {
      binding_hash: `purge-test-${suffix}`,
      institution_id: institutionId,
      agent_id: "00000000-0000-0000-0000-000000000000",
      agent_version_id: "00000000-0000-0000-0000-000000000000",
      expires_at: expiredAt.toISOString(),
    }).single();
    expect(binding).toBeTruthy();
    const conversationId = (binding as { id: string }).id;

    const attachmentId = crypto.randomUUID();
    await admin!.from("agent_attachments").insert({
      id: attachmentId,
      conversation_id: conversationId,
      display_name: "purge-test.txt",
      declared_mime: "text/plain",
      byte_size: 5,
      checksum: "a".repeat(64),
      state: "ready",
      object_ref: `purge-test/${attachmentId}`,
      object_iv: "000000000000000000000000",
      object_authentication_tag: "00000000000000000000000000000000",
      expires_at: expiredAt.toISOString(),
    });

    await admin!.from("agent_sensitive_values").insert({
      conversation_id: conversationId,
      purpose: "test",
      field_key: "test_field",
      ciphertext: "\\x010203",
      iv: "\\x000000000000000000000000",
      authentication_tag: "\\x00000000000000000000000000000000",
      expires_at: expiredAt.toISOString(),
    });

    await admin!.from("agent_attachment_artifacts").insert({
      attachment_id: attachmentId,
      processing_state: "ready",
      parse_job_key: "b".repeat(64),
      parser_version: "parser-test",
      encrypted_artifact_ref: `artifacts/${conversationId}/${attachmentId}/markdown`,
      artifact_iv: "111111111111111111111111",
      artifact_authentication_tag: "22222222222222222222222222222222",
      location_summary: "sections=1",
      expires_at: expiredAt.toISOString(),
    });
    await admin!.storage.from("attachments").upload(
      `purge-test/${attachmentId}`,
      new Uint8Array([1, 2, 3, 4, 5]),
      { contentType: "application/octet-stream" },
    );
    await admin!.storage.from("attachments").upload(
      `artifacts/${conversationId}/${attachmentId}/markdown`,
      new Uint8Array([6, 7, 8]),
      { contentType: "application/octet-stream" },
    );

    const report = await purgeExpiredSessionAttachments({
      db: admin!,
      now,
    });

    expect(report.sessionsPurged).toBeGreaterThanOrEqual(1);
    expect(report.attachmentsCleaned).toBeGreaterThanOrEqual(1);

    const { data: checkConv } = await admin!
      .from("agent_conversations")
      .select("id")
      .eq("id", conversationId)
      .maybeSingle();
    expect(checkConv).toBeNull();

    const { data: checkAtt } = await admin!
      .from("agent_attachments")
      .select("id")
      .eq("id", attachmentId)
      .maybeSingle();
    expect(checkAtt).toBeNull();

    const { data: removedOriginal } = await admin!.storage
      .from("attachments")
      .download(`purge-test/${attachmentId}`);
    expect(removedOriginal).toBeNull();
    const { data: removedArtifact } = await admin!.storage
      .from("attachments")
      .download(`artifacts/${conversationId}/${attachmentId}/markdown`);
    expect(removedArtifact).toBeNull();
  });
});

describe("attachment purge safety", () => {
  it("throws on storage removal failure before deleting the expired conversation", async () => {
    const conversationId = crypto.randomUUID();
    let conversationDeleted = false;
    const db = {
      from(table: string) {
        if (table === "agent_conversations") {
          return {
            select: () => ({
              lt: async () => ({ data: [{ id: conversationId }], error: null }),
            }),
            delete: () => ({
              eq: async () => {
                conversationDeleted = true;
                return { error: null };
              },
            }),
          };
        }
        if (table === "agent_attachments") {
          return {
            select: () => ({
              eq: async () => ({
                data: [{ id: crypto.randomUUID(), object_ref: "original/object" }],
                error: null,
              }),
            }),
          };
        }
        if (table === "agent_attachment_artifacts") {
          return {
            select: () => ({
              in: async () => ({
                data: [{ encrypted_artifact_ref: "artifacts/object" }],
                error: null,
              }),
            }),
          };
        }
        return {
          delete: () => ({
            eq: async () => ({ error: null }),
            lt: async () => ({ error: null }),
          }),
        };
      },
      storage: {
        from: vi.fn(() => ({
          remove: async () => ({ error: new Error("storage unavailable") }),
        })),
      },
    } as unknown as ReturnType<typeof adminClient>;

    await expect(purgeExpiredSessionAttachments({ db, now: new Date() }))
      .rejects.toThrow("storage unavailable");
    expect(conversationDeleted).toBe(false);
  });
});
