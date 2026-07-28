import { describe, expect, it } from "vitest";
import { GovAgentRepositoryImpl } from "@/lib/gov-agent/repository";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";

function supabaseStub(overrides: {
  snapshotRow?: Record<string, unknown> | null;
  rpcResult?: { data: unknown; error: unknown };
}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return overrides.rpcResult ?? { data: [{ new_version: 2, message_ids: [] }], error: null };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: overrides.snapshotRow ?? null, error: null }),
          order: () => ({
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      }),
    }),
  } as never;
  return { client, calls };
}

describe("snapshot persistence (gate_state + run_state)", () => {
  it("loadSnapshot parses gate_state and run_state", async () => {
    const gate = initialGateState();
    const { client } = supabaseStub({
      snapshotRow: {
        gate_state: JSON.parse(JSON.stringify(gate)),
        run_state: '{"$schemaVersion":"1.14"}',
        conversation_version: 3,
      },
    });
    const repo = new GovAgentRepositoryImpl(client);
    const snapshot = await repo.loadSnapshot("conv-1");
    expect(snapshot?.gateState).toEqual(gate);
    expect(snapshot?.runState).toBe('{"$schemaVersion":"1.14"}');
    expect(snapshot?.conversationVersion).toBe(3);
  });

  it("loadSnapshot throws SNAPSHOT_INVALID on a corrupt gate state", async () => {
    const { client } = supabaseStub({
      snapshotRow: { gate_state: { bogus: true }, run_state: null, conversation_version: 1 },
    });
    const repo = new GovAgentRepositoryImpl(client);
    await expect(repo.loadSnapshot("conv-1")).rejects.toThrow(/SNAPSHOT_INVALID/);
  });

  it("commitBoundary sends p_gate_state and p_run_state to the RPC", async () => {
    const { client, calls } = supabaseStub({});
    const repo = new GovAgentRepositoryImpl(client);
    const gate = initialGateState();
    await repo.commitBoundary({
      conversationId: "conv-1",
      turnId: "turn-1",
      expectedVersion: 1,
      state: "awaiting_consent",
      gateState: gate,
      runState: '{"$schemaVersion":"1.14"}',
      messages: [],
      event: { action: "turn_pending", state: "awaiting_consent", timestamp: new Date().toISOString() },
    });
    const rpc = calls.find((call) => call.fn === "commit_agent_workflow_boundary");
    expect(rpc).toBeDefined();
    expect(rpc!.args.p_gate_state).toEqual(JSON.parse(JSON.stringify(gate)));
    expect(rpc!.args.p_run_state).toBe('{"$schemaVersion":"1.14"}');
  });
});
