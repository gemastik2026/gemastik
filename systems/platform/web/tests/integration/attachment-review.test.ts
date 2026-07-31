import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminClient,
  anonymousClient,
  authenticatedClient,
  integrationEnabled,
} from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const globalAgentId = "00000000-0000-4000-8000-000000000001";
const reviewOperation = "ppid.create_information_request";
const secondaryOperation = "ppid.submit_information_request";
const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

suite("attachment review integration", () => {
  if (!integrationEnabled) {
    it("skipped - SUPABASE_TEST_TARGET_CONFIRMED not set", () => {});
    return;
  }

  const admin = adminClient();
  const conversationIds: string[] = [];
  const attachmentIds: string[] = [];
  let institutionId = "";
  let userId = "";
  let userEmail = "";
  const userPassword = "Only-for-confirmed-development-42!";

  beforeAll(async () => {
    userEmail = `review-test-${suffix}@example.invalid`;
    const { data: user, error: userError } = await admin.auth.admin.createUser({
      email: userEmail,
      password: userPassword,
      email_confirm: true,
    });
    if (userError) throw userError;
    userId = user.user.id;
    await admin.from("profiles").upsert({ id: userId, email: userEmail });

    const { data: institution, error: institutionError } = await admin
      .from("institutions")
      .insert({
        name: `Review-Test-${suffix}`,
        slug: `review-test-${suffix}`,
        created_by: userId,
      })
      .select("id")
      .single();
    if (institutionError) throw institutionError;
    institutionId = institution.id;

    await admin.from("institution_members").insert({
      institution_id: institutionId,
      user_id: userId,
      role: "institution_admin",
      status: "active",
    });

    for (let index = 0; index < 2; index += 1) {
      const bindingHash = crypto.randomUUID().replace(/-/g, "").repeat(2);
      const { data: conversation, error: conversationError } = await admin
        .from("agent_conversations")
        .insert({
          binding_hash: bindingHash,
          institution_id: institutionId,
          agent_id: globalAgentId,
          public_state: "active",
          expires_at: expiresAt,
        })
        .select("id")
        .single();
      if (conversationError) throw conversationError;
      conversationIds.push(conversation.id);
    }

    const { data: attachments, error: attachmentError } = await admin
      .from("agent_attachments")
      .insert([
        {
          conversation_id: conversationIds[0],
          display_name: "identity.jpg",
          declared_mime: "image/jpeg",
          byte_size: 1_000,
          checksum: "a".repeat(64),
          state: "ready",
          object_ref: `test/${suffix}/identity.jpg`,
          object_iv: "00".repeat(12),
          object_authentication_tag: "00".repeat(16),
          expires_at: expiresAt,
        },
        {
          conversation_id: conversationIds[0],
          display_name: "request.pdf",
          declared_mime: "application/pdf",
          byte_size: 2_000,
          checksum: "b".repeat(64),
          state: "ready",
          object_ref: `test/${suffix}/request.pdf`,
          object_iv: "11".repeat(12),
          object_authentication_tag: "11".repeat(16),
          expires_at: expiresAt,
        },
        {
          conversation_id: conversationIds[1],
          display_name: "other.pdf",
          declared_mime: "application/pdf",
          byte_size: 3_000,
          checksum: "c".repeat(64),
          state: "ready",
          object_ref: `test/${suffix}/other.pdf`,
          object_iv: "22".repeat(12),
          object_authentication_tag: "22".repeat(16),
          expires_at: expiresAt,
        },
      ])
      .select("id");
    if (attachmentError) throw attachmentError;
    attachmentIds.push(...attachments.map((attachment) => attachment.id));
  });

  afterAll(async () => {
    for (const conversationId of conversationIds) {
      await admin.from("agent_conversations").delete().eq("id", conversationId);
    }
    if (institutionId) {
      await admin.from("institutions").delete().eq("id", institutionId);
    }
    if (userId) {
      await admin.auth.admin.deleteUser(userId);
    }
  });

  it("versions reviews independently by conversation and operation", async () => {
    const { data: version, error } = await admin.rpc("replace_attachment_review", {
      p_conversation_id: conversationIds[0],
      p_operation: reviewOperation,
      p_expected_review_version: 0,
      p_assignments: [
        { attachmentId: attachmentIds[0], fieldKey: "ktp" },
        { attachmentId: attachmentIds[1], fieldKey: "request_letter" },
      ],
    });

    expect(error).toBeNull();
    expect(version).toBe(1);

    const { data: secondOperationVersion, error: secondOperationError } =
      await admin.rpc("replace_attachment_review", {
        p_conversation_id: conversationIds[0],
        p_operation: secondaryOperation,
        p_expected_review_version: 0,
        p_assignments: [
          { attachmentId: attachmentIds[1], fieldKey: "request_letter" },
        ],
      });
    expect(secondOperationError).toBeNull();
    expect(secondOperationVersion).toBe(1);

    const { data: secondConversationVersion, error: secondConversationError } =
      await admin.rpc("replace_attachment_review", {
        p_conversation_id: conversationIds[1],
        p_operation: reviewOperation,
        p_expected_review_version: 0,
        p_assignments: [
          { attachmentId: attachmentIds[2], fieldKey: "request_letter" },
        ],
      });
    expect(secondConversationError).toBeNull();
    expect(secondConversationVersion).toBe(1);

    const { data: nextVersion, error: nextVersionError } = await admin.rpc(
      "replace_attachment_review",
      {
        p_conversation_id: conversationIds[0],
        p_operation: reviewOperation,
        p_expected_review_version: 1,
        p_assignments: [
          { attachmentId: attachmentIds[1], fieldKey: "request_letter" },
        ],
      },
    );
    expect(nextVersionError).toBeNull();
    expect(nextVersion).toBe(2);
  });

  it("rejects an attachment owned by another conversation", async () => {
    const { error } = await admin.rpc("replace_attachment_review", {
      p_conversation_id: conversationIds[0],
      p_operation: "ppid.cross_conversation_test",
      p_expected_review_version: 0,
      p_assignments: [
        { attachmentId: attachmentIds[2], fieldKey: "request_letter" },
      ],
    });

    expect(error?.message).toContain("ATTACHMENT_SCOPE_OR_READINESS_VIOLATION");
  });

  it("locks exactly the persisted attachment, field, and checksum set", async () => {
    const { data: locked, error: lockError } = await admin.rpc(
      "lock_attachment_review",
      {
        p_conversation_id: conversationIds[0],
        p_operation: reviewOperation,
        p_review_version: 1,
      },
    );

    expect(lockError).toBeNull();
    expect(locked).toBe(true);

    const { data: links, error: linksError } = await admin
      .from("agent_attachment_links")
      .select(
        "attachment_id, field_key, locked_at, locked_checksum, invalidated_at",
      )
      .eq("conversation_id", conversationIds[0])
      .eq("operation", reviewOperation)
      .eq("review_version", 1)
      .order("field_key");
    expect(linksError).toBeNull();
    expect(links).toEqual([
      {
        attachment_id: attachmentIds[0],
        field_key: "ktp",
        locked_at: expect.any(String),
        locked_checksum: "a".repeat(64),
        invalidated_at: null,
      },
      {
        attachment_id: attachmentIds[1],
        field_key: "request_letter",
        locked_at: expect.any(String),
        locked_checksum: "b".repeat(64),
        invalidated_at: null,
      },
    ]);

    const { data: unrelatedLinks } = await admin
      .from("agent_attachment_links")
      .select("locked_at, locked_checksum")
      .eq("conversation_id", conversationIds[0])
      .eq("operation", secondaryOperation)
      .eq("review_version", 1);
    expect(unrelatedLinks).toEqual([
      { locked_at: null, locked_checksum: null },
    ]);

    await admin
      .from("agent_attachments")
      .update({ checksum: "d".repeat(64) })
      .eq("id", attachmentIds[0]);
    const { error: changedError } = await admin.rpc("lock_attachment_review", {
      p_conversation_id: conversationIds[0],
      p_operation: reviewOperation,
      p_review_version: 1,
    });
    expect(changedError?.message).toContain("ATTACHMENT_REVIEW_CHANGED");
    await admin
      .from("agent_attachments")
      .update({ checksum: "a".repeat(64) })
      .eq("id", attachmentIds[0]);
  });

  it("denies both review RPCs to anon and authenticated roles", async () => {
    const anon = anonymousClient();
    const authenticated = await authenticatedClient(userEmail, userPassword);
    const replaceArguments = {
      p_conversation_id: conversationIds[0],
      p_operation: "ppid.denied_test",
      p_expected_review_version: 0,
      p_assignments: [
        { attachmentId: attachmentIds[0], fieldKey: "ktp" },
      ],
    };
    const lockArguments = {
      p_conversation_id: conversationIds[0],
      p_operation: reviewOperation,
      p_review_version: 1,
    };

    for (const client of [anon, authenticated]) {
      const { error: replaceError } = await client.rpc(
        "replace_attachment_review",
        replaceArguments,
      );
      expect(replaceError).not.toBeNull();

      const { error: lockError } = await client.rpc(
        "lock_attachment_review",
        lockArguments,
      );
      expect(lockError).not.toBeNull();
    }
  });
});
