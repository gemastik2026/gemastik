import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = path.resolve(
  "supabase/migrations/20260806140000_reassign_ppid_mcp_owner.sql",
);

describe("PPID MCP owner repair migration", () => {
  it("contains the fail-closed owner repair contract", () => {
    const sql = readFileSync(migrationPath, "utf8").toLowerCase();

    expect(sql).toContain("lower(btrim(connection.name)) = 'ppid adapter'");
    expect(sql).toContain("slug::text = 'pemkab-bojonegoro'");
    expect(sql).toContain("slug::text = 'ppid'");
    expect(sql).toContain("ppid_mcp_owner_target_missing");
    expect(sql).toContain("ppid_mcp_owner_conflict");
    expect(sql).toContain("drop trigger if exists mcp_connections_owner_immutable");
    expect(sql).toContain("create trigger mcp_connections_owner_immutable");
    expect(sql).toContain("update public.mcp_connections");
    expect(sql).toContain("update public.mcp_tools");
    expect(sql).toContain("update public.mcp_tool_access_policies");
    expect(sql).toContain("update public.mcp_document_policy_mappings");
    expect(sql).toContain("update public.mcp_mutation_idempotency");
    expect(sql).toContain("mcp.connection_owner_reassigned");
  });
});
