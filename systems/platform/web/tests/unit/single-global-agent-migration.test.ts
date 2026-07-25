import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260727010000_single_global_agent_flat_skills.sql",
  ),
  "utf8",
);

describe("single global Agent migration contract", () => {
  it("removes institution Agent creation and enforces one deterministic Agent", () => {
    expect(migration).toContain(
      "drop trigger if exists institutions_create_default_agent",
    );
    expect(migration).toContain("truncate table public.agents cascade");
    expect(migration).toContain("agents_global_id_check");
    expect(migration).toContain("agents_global_scope_check");
    expect(migration).toContain(
      "'00000000-0000-4000-8000-000000000001'::uuid",
    );
  });

  it("keeps Skills flat and permits platform or institution ownership", () => {
    expect(migration).toContain(
      "create type public.skill_owner_scope as enum ('platform', 'institution')",
    );
    expect(migration).toContain("skills_owner_shape_check");
    expect(migration).toContain("skill_packages_skill_id_fkey");
    expect(migration).not.toMatch(/parent_skill_id|skill_hierarchy/);
  });

  it("retains Knowledge and MCP while scheduling global Knowledge re-indexing", () => {
    expect(migration).toContain("delete from public.knowledge_jobs");
    expect(migration).toContain("'index_revision'::public.knowledge_job_operation");
    expect(migration).not.toMatch(
      /truncate table public\.(knowledge_sources|mcp_connections)/,
    );
  });
});
