import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20260801090000_skill_creator_system_workflow.sql"),
  "utf8",
);

describe("Skill Creator system workflow migration", () => {
  it("adds only the nullable system role identity and its invariants", () => {
    expect(migration).toMatch(/add column system_role text/);
    expect(migration).toMatch(/system_role is null or system_role = 'skill_creator_workflow'/);
    expect(migration).toMatch(/create unique index skills_system_role_key/);
    expect(migration).toMatch(/where system_role is not null/);
    expect(migration).toMatch(/owner_scope = 'platform'[\s\S]*institution_id is null/);
  });

  it("seeds a published revision-backed SKILL.md without a Creator table", () => {
    expect(migration).toContain("inline+base64:");
    expect(migration).toContain("SKILL.md");
    expect(migration).toContain("'published'");
    expect(migration).toContain("private.seed_skill_creator_workflow");
    expect(migration).not.toMatch(/create table .*creator/i);
  });

  it("keeps workflow behavior in the seeded markdown body", () => {
    for (const tool of [
      "ask_admin", "read_working_files", "apply_working_file_operations",
      "search_knowledge", "call_read_only_mcp", "define_test_cases",
      "run_validation", "run_behavioral_evaluation",
      "run_closed_sandbox_check", "report_ready",
    ]) expect(migration).toContain(tool);
    expect(migration).toContain("Never save, publish, unpublish, archive, restore, duplicate, or delete a Skill");
  });
});
