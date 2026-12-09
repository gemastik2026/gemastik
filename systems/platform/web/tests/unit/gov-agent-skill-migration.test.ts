import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260819120000_gov_agent_skill_activation_state.sql",
  ),
  "utf8",
);
const typeQualificationMigration = readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260819122249_fix_gov_agent_boundary_type_qualification.sql",
  ),
  "utf8",
);
const eventNormalizationMigration = readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260819122642_normalize_gov_agent_boundary_event_type.sql",
  ),
  "utf8",
);
const auditMappingMigration = readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260819124706_correct_gov_agent_boundary_audit_mapping.sql",
  ),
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
    expect(migration).toMatch(
      /grant execute on function public\.commit_agent_workflow_boundary[\s\S]*to service_role/,
    );
  });

  it("keeps the secure boundary RPC executable with the empty search path", () => {
    expect(typeQualificationMigration).toMatch(/set search_path = ''/i);
    expect(typeQualificationMigration).toContain(
      "v_message_record.role::public.agent_message_role",
    );
    expect(typeQualificationMigration).not.toContain("v_message_record.role::agent_message_role");
    expect(eventNormalizationMigration).toContain("v_event_type := case");
    expect(auditMappingMigration).toContain(
      "when p_event_type = 'turn_terminal' and p_event_outcome = 'failed' then 'error'",
    );
    expect(auditMappingMigration).toContain("when p_event_outcome = 'failed' then 'failure'");
    expect(auditMappingMigration).toContain("when p_event_outcome = 'completed' then 'success'");
    expect(auditMappingMigration).toContain("else 'unknown'");
  });
});
