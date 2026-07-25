import { describe, expect, it } from "vitest";
import { integrationEnabled, adminClient } from "./helpers/supabase";
import crypto from "node:crypto";

function hash(seed: string): string {
  return crypto.createHash("sha256").update(seed).digest("hex");
}

const suite = integrationEnabled ? describe : describe.skip;

suite("Gov-Agent resume idempotency", () => {
  it("replays a running turn on duplicate idempotency key", async () => {
    const db = adminClient();
    const binding = hash("replay-test-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { data: createData, error: createErr } = await db.rpc(
      "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      },
    );
    expect(createErr).toBeNull();
    expect(createData).not.toBeNull();
    const conv = createData![0];
    expect(conv).toBeDefined();
    const conversationId = conv.id;

    const key = hash("dup-key-" + crypto.randomUUID());
    const reqHash = hash('{"msg":"hello"}');
    const { data: firstData, error: firstErr } = await db.rpc(
      "begin_agent_turn", {
        conversation_id: conversationId,
        expected_version: 0,
        idempotency_key: key,
        request_hash: reqHash,
      },
    );
    expect(firstErr).toBeNull();
    expect(firstData).not.toBeNull();
    const first = firstData![0];
    expect(first.kind).toBe("started");

    const { data: secondData, error: secondErr } = await db.rpc(
      "begin_agent_turn", {
        conversation_id: conversationId,
        expected_version: 0,
        idempotency_key: key,
        request_hash: reqHash,
      },
    );
    expect(secondErr).toBeNull();
    expect(secondData).not.toBeNull();
    const second = secondData![0];
    expect(second.kind).toBe("existing");
    expect(second.turn_id).toBe(first.turn_id);
  });

  it.todo("recovers a running turn by finishing as unknown on abort");

  it.todo("rejects stale version with VERSION_CONFLICT stream");

  it("resume concurrently with same binding returns equal IDs", async () => {
    const db = adminClient();
    const binding = hash("concurrent-resume-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

    const results = await Promise.all([
      db.rpc("resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      }),
      db.rpc("resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      }),
      db.rpc("resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      }),
    ]);

    const ids = results.map((r) => {
      expect(r.error).toBeNull();
      return (r.data as Array<{ id: string }>)[0].id;
    });
    expect(new Set(ids).size).toBe(1);
  });

  it("begin_agent_turn concurrently: one started, one replay", async () => {
    const db = adminClient();
    const binding = hash("concurrent-turn-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { data: resumeData } = await db.rpc(
      "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      },
    );
    const conv = resumeData![0];
    const key = hash("concurrent-key-" + crypto.randomUUID());
    const reqHash = hash('{"msg":"concurrent"}');

    const results = await Promise.all([
      db.rpc("begin_agent_turn", {
        conversation_id: conv.id,
        expected_version: 0,
        idempotency_key: key,
        request_hash: reqHash,
      }),
      db.rpc("begin_agent_turn", {
        conversation_id: conv.id,
        expected_version: 0,
        idempotency_key: key,
        request_hash: reqHash,
      }),
    ]);

    const kinds = results.map((r) => {
      expect(r.error).toBeNull();
      return (r.data as Array<{ kind: string }>)[0].kind;
    });
    expect(kinds.sort()).toEqual(["existing", "started"]);
    const ids = results.map((r) =>
      (r.data as Array<{ turn_id: string | null }>)[0].turn_id
    ).filter(Boolean);
    expect(new Set(ids).size).toBe(1);
  });

  it("reuse key with different request hash yields idempotency_conflict", async () => {
    const db = adminClient();
    const binding = hash("idempotency-conflict-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { data: resumeData } = await db.rpc(
      "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: expiresAt,
      },
    );
    const conv = resumeData![0];

    const key = hash("conflict-key-" + crypto.randomUUID());
    const reqHash1 = hash('{"msg":"first"}');
    const reqHash2 = hash('{"msg":"second"}');

    const { error: firstErr } = await db.rpc("begin_agent_turn", {
      conversation_id: conv.id,
      expected_version: 0,
      idempotency_key: key,
      request_hash: reqHash1,
    });
    expect(firstErr).toBeNull();

    const { data: second, error: secondErr } = await db.rpc("begin_agent_turn", {
      conversation_id: conv.id,
      expected_version: 0,
      idempotency_key: key,
      request_hash: reqHash2,
    });
    expect(secondErr).toBeNull();
    expect((second as Array<{ kind: string }>)[0].kind).toBe("idempotency_conflict");
  });

  it("touch_agent_session slides expires_at forward", async () => {
    const db = adminClient();
    const binding = hash("touch-session-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const shortExpiry = new Date(Date.now() + 60_000).toISOString();
    const { data: resumeData } = await db.rpc(
      "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: shortExpiry,
      },
    );
    expect(resumeData).not.toBeNull();
    const conv = resumeData![0];
    expect(conv).toBeDefined();

    const { data: initial } = await db
      .from("agent_conversations")
      .select("expires_at")
      .eq("id", conv.id)
      .single();
    const initialExpiry = new Date(initial!.expires_at).getTime();

    // Wait a tiny bit then touch
    await new Promise((r) => setTimeout(r, 100));
    const { error: touchErr } = await db.rpc("touch_agent_session", {
      conversation_id: conv.id,
      binding_hash: binding,
    });
    expect(touchErr).toBeNull();

    const { data: after } = await db
      .from("agent_conversations")
      .select("expires_at")
      .eq("id", conv.id)
      .single();
    const afterExpiry = new Date(after!.expires_at).getTime();
    expect(afterExpiry).toBeGreaterThan(initialExpiry);
    // Should be ~24h from now, not ~1min
    expect(afterExpiry).toBeGreaterThan(Date.now() + 86_000_000);
  });

  it("expired conversation becomes cleanup_pending on resume attempt", async () => {
    const db = adminClient();
    const binding = hash("expired-cleanup-" + crypto.randomUUID());
    const agentId = "00000000-0000-0000-0000-000000000001";
    const institutionId = "00000000-0000-0000-0000-000000000001";
    const agentVersionId = "00000000-0000-0000-0000-000000000001";
    const pastExpiry = new Date(Date.now() - 10_000).toISOString();

    // Manually insert an expired active conversation
    const { data: inserted, error: insErr } = await db
      .from("agent_conversations")
      .insert({
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        public_state: "routing",
        expires_at: pastExpiry,
        session_status: "active",
      })
      .select("id")
      .single();
    expect(insErr).toBeNull();
    expect(inserted).toBeDefined();

    // Now resume with a fresh expiry — should mark existing as cleanup_pending
    const freshExpiry = new Date(Date.now() + 86_400_000).toISOString();
    const { data: resumeData, error: resumeErr } = await db.rpc(
      "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: institutionId,
        agent_id: agentId,
        agent_version_id: agentVersionId,
        expires_at: freshExpiry,
      },
    );
    expect(resumeErr).toBeNull();
    expect(resumeData).not.toBeNull();
    const resumed = resumeData![0];
    expect(resumed).toBeDefined();
    expect(resumed!.id).not.toBe(inserted!.id);

    // Check old conversation is now cleanup_pending
    const { data: oldConv } = await db
      .from("agent_conversations")
      .select("session_status")
      .eq("id", inserted!.id)
      .single();
    expect(oldConv!.session_status).toBe("cleanup_pending");
  });
});
