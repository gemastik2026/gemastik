import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = path.join(
  process.cwd(),
  "supabase/migrations/20260812120000_platform_owner_create_context.sql",
);

describe("Platform owner create migration contract", () => {
  it("adds a fail-closed Platform-admin institution target branch", () => {
    const sql = fs.readFileSync(migrationPath, "utf8");

    expect(sql).toMatch(/resolve_management_owner/);
    expect(sql).toMatch(/p_portal\s*=\s*'platform'/i);
    expect(sql).toMatch(/p_context_institution_id\s+is\s+null/i);
    expect(sql).toMatch(/global_role\s*=\s*'platform_admin'/i);
    expect(sql).toMatch(/status\s*=\s*'active'/i);
    expect(sql).toMatch(/p_context_institution_slug/i);
  });
});
