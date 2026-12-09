import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("replace_mcp_discovery migration", () => {
  it("qualifies colliding parameters and rejects partially accepted discovery payloads", () => {
    const sql = readFileSync(
      path.resolve("supabase/migrations/20260721034500_fix_mcp_discovery_ambiguity.sql"),
      "utf8",
    ).toLowerCase();

    expect(sql).toContain("existing_tool.connection_id = replace_mcp_discovery.connection_id");
    expect(sql).toContain("replace_mcp_discovery.connection_id,");
    expect(sql).toContain("get diagnostics inserted_tool_count = row_count");
    expect(sql).toContain("inserted_tool_count <> jsonb_array_length(replace_mcp_discovery.tools)");
    expect(sql).toContain("to service_role");
  });
});
