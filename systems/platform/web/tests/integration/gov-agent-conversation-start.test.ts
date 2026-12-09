import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { integrationEnabled, adminClient, rpcCall } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

suite("Gov-Agent conversation start", () => {
  it("creates an active conversation through the production RPC contract", async () => {
    const db = adminClient();
    const binding = crypto
      .createHash("sha256")
      .update(`conversation-start-${crypto.randomUUID()}`)
      .digest("hex");
    let conversationId: string | undefined;

    try {
      const result = await rpcCall(db, "resume_or_create_agent_conversation", {
        binding_hash: binding,
        institution_id: null,
        agent_id: GLOBAL_AGENT_ID,
        agent_version_id: null,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });

      expect(result.error).toBeNull();
      expect(result.data).toEqual([
        expect.objectContaining({
          id: expect.any(String),
          version: 0,
          session_status: "active",
          created_at: expect.any(String),
        }),
      ]);

      conversationId = (result.data as Array<{ id: string }>)[0]?.id;
    } finally {
      if (conversationId) {
        await db.from("agent_conversations").delete().eq("id", conversationId);
      }
    }
  });
});
