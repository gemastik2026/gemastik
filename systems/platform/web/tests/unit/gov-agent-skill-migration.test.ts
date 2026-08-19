import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  path.join(process.cwd(), "supabase/migrations/20260819120000_gov_agent_skill_activation_state.sql"),
  "utf8",
);

describe("Gov-Agent Skill activation migration", () => {
  it("adds a bounded persisted activation state and replaces the boundary RPC atomically", () => {
    expect(migration).toMatch(/add column if not exists skill_state jsonb not null/i);
    expect(migration).toMatch(/skill_state->>'schemaVersion' = '1'/);
    expect(migration).toMatch(/p_skill_state jsonb/);
    expect(migration).toMatch(/jsonb_array_length\(p_skill_state->'activations'\) > 32/);
    expect(migration).toMatch(/MESSAGES_INVALID/);
    expect(migration).toMatch(/ATTACHMENT_SCOPE_VIOLATION/);
    expect(migration).toMatch(/skill_state = excluded\.skill_state/);
    expect(migration).toMatch(/revoke execute on function public\.commit_agent_workflow_boundary/);
    expect(migration).toMatch(/grant execute on function public\.commit_agent_workflow_boundary[\s\S]*to service_role/);
  });
});
