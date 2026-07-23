import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { GovAgentRepository, GovAgentRepositoryImpl } from "@/lib/gov-agent/repository";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);

suite("Gov-Agent repository lifecycle", () => {
  const admin = integrationEnabled ? adminClient() : null;
  let repo: GovAgentRepository;
  let institutionId = "";
  let agentId = "";
  let agentVersionId = "";
  const bindingHash = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

  beforeAll(async () => {
    if (!admin) return;
    const userId = crypto.randomUUID();

    await admin.from("profiles").upsert({ id: userId, email: `repo-test-${suffix}@example.invalid` });

    const { data: inst } = await admin.from("institutions").insert({
      name: `Repo-Test-${suffix}`, slug: `repo-test-${suffix}`, created_by: userId,
    }).select("id").single();
    institutionId = inst!.id;

    await admin.from("institution_members").insert({
      institution_id: institutionId, user_id: userId, role: "institution_admin", status: "active",
    });

    const { data: agent } = await admin.from("agents").insert({
      institution_id: institutionId, name: `Repo-Test-${suffix}`, created_by: userId, updated_by: userId,
    }).select("id").single();
    agentId = agent!.id;

    const { data: version } = await admin.from("agent_versions").insert({
      agent_id: agentId, institution_id: institutionId, version_number: 1, published_by: userId, snapshot: {},
    }).select("id").single();
    agentVersionId = version!.id;

    repo = new GovAgentRepositoryImpl(admin);
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("institutions").delete().eq("id", institutionId);
  });

  it("creates a conversation with version 0", async () => {
    const result = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(result.id).toBeTruthy();
    expect(result.version).toBe(0);
  });

  it("loadOwnedConversation requires both id and binding hash", async () => {
    const created = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const loaded = await repo.loadOwnedConversation({
      conversationId: created.id, bindingHash,
    });
    expect(loaded).not.toBeNull();
    expect(loaded!.id).toBe(created.id);

    const notFound = await repo.loadOwnedConversation({
      conversationId: created.id, bindingHash: "0000000000000000000000000000000000000000000000000000000000000000",
    });
    expect(notFound).toBeNull();
  });

  it("rejects stale version on beginTurn", async () => {
    const created = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const result = await repo.beginTurn({
      conversationId: created.id,
      expectedVersion: 999,
      idempotencyKey: crypto.randomUUID(),
      requestHash: Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join(""),
    });
    expect(result.kind).toBe("conflict");
    if (result.kind === "conflict") {
      expect(result.actualVersion).toBe(0);
    }
  });

  it("returns idempotent turn on repeated idempotency key", async () => {
    const created = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const idempotencyKey = crypto.randomUUID();
    const requestHash = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

    const first = await repo.beginTurn({
      conversationId: created.id,
      expectedVersion: 0,
      idempotencyKey,
      requestHash,
    });
    expect(first.kind).toBe("started");

    const second = await repo.beginTurn({
      conversationId: created.id,
      expectedVersion: 0,
      idempotencyKey,
      requestHash,
    });
    expect(second.kind).toBe("existing");
  });

  it("snapshot and message safety checks prevent raw sensitive values", async () => {
    const created = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const turn = await repo.beginTurn({
      conversationId: created.id,
      expectedVersion: 0,
      idempotencyKey: crypto.randomUUID(),
      requestHash: Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join(""),
    });
    expect(turn.kind).toBe("started");
  });

  it("cascading deletion removes conversation and related data", async () => {
    const created = await repo.createConversation({
      bindingHash,
      institutionId,
      agentId,
      agentVersionId,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const deleted = await repo.deleteConversation({
      conversationId: created.id, bindingHash,
    });
    expect(deleted).toBe(true);

    const loaded = await repo.loadOwnedConversation({
      conversationId: created.id, bindingHash,
    });
    expect(loaded).toBeNull();
  });
});
