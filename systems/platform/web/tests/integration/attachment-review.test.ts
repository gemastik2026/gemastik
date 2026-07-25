import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";
import { saveAttachmentReview, lockAttachmentReview } from "@/lib/gov-agent/attachments/review";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);

suite("attachment review integration", () => {
  if (!integrationEnabled) {
    it("skipped - SUPABASE_TEST_TARGET_CONFIRMED not set", () => {});
    return;
  }

  const admin = adminClient();
  const repo = new AttachmentRepositoryImpl(admin);
  let conversationId: string;
  let attachmentId: string;

  beforeAll(async () => {
    const userId = crypto.randomUUID();
    await admin.from("profiles").upsert({
      id: userId,
      email: `review-test-${suffix}@example.invalid`,
    });

    const { data: inst } = await admin
      .from("institutions")
      .insert({ name: `Review-Test-${suffix}`, slug: `review-test-${suffix}`, created_by: userId })
      .select("id")
      .single();
    const institutionId = inst!.id;

    await admin.from("institution_members").insert({
      institution_id: institutionId, user_id: userId, role: "institution_admin", status: "active",
    });

    const { data: agent } = await admin
      .from("agents")
      .insert({ institution_id: institutionId, name: `Review-Test-${suffix}`, created_by: userId, updated_by: userId })
      .select("id")
      .single();
    const agentId = agent!.id;

    const bindingHash = `review-binding-${suffix}`;
    const { data: conv } = await admin.rpc("resume_or_create_agent_conversation", {
      binding_hash: bindingHash,
      institution_id: institutionId,
      agent_id: agentId,
      agent_version_id: agentId,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    });
    const convId = conv?.[0]?.id;
    if (!convId) throw new Error("Failed to create conversation");
    conversationId = convId;

    const { data: att } = await admin
      .from("agent_attachments")
      .insert({
        conversation_id: conversationId,
        display_name: "test.jpg",
        declared_mime: "image/jpeg",
        byte_size: 1000,
        checksum: "a".repeat(64),
        state: "ready",
        object_ref: "test/test.jpg",
        object_iv: "00".repeat(6),
        object_authentication_tag: "00".repeat(16),
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      })
      .select("id")
      .single();
    attachmentId = att!.id;
  });

  afterAll(async () => {
    if (attachmentId) {
      await admin.from("agent_attachments").delete().eq("id", attachmentId);
    }
    if (conversationId) {
      await admin.from("agent_conversations").delete().eq("id", conversationId);
    }
  });

  it("saves an attachment review link", async () => {
    const result = await saveAttachmentReview(repo, {
      conversationId,
      bindingHash: `review-binding-${suffix}`,
      operation: "register:complaint",
      fieldKeys: { ktp_scan: [attachmentId] },
      expectedReviewVersion: 0,
    });

    expect(result.reviewVersion).toBe(1);

    const links = await repo.loadAttachmentLinks({ conversationId });
    const link = links.find((l) => l.attachmentId === attachmentId);
    expect(link).toBeDefined();
    expect(link!.fieldKey).toBe("ktp_scan");
    expect(link!.operation).toBe("register:complaint");
    expect(link!.reviewVersion).toBe(1);
  });

  it("locks a review without throwing", async () => {
    await expect(
      lockAttachmentReview(repo, {
        conversationId,
        bindingHash: `review-binding-${suffix}`,
        reviewVersion: 1,
        attachments: [
          { id: attachmentId, checksum: "a".repeat(64), fieldKey: "ktp_scan" },
        ],
      }),
    ).resolves.toBeUndefined();
  });

  it("rejects version conflict on save", async () => {
    await expect(
      saveAttachmentReview(repo, {
        conversationId,
        bindingHash: `review-binding-${suffix}`,
        operation: "register:complaint",
        fieldKeys: { ktp_scan: [attachmentId] },
        expectedReviewVersion: 99,
      }),
    ).rejects.toThrow("VERSION_CONFLICT");
  });
});
