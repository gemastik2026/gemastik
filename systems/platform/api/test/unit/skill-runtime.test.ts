import { describe, expect, it, vi } from "vitest";
import { SkillRuntimeLoader } from "../../src/conversations/agent/skill-runtime";

function loaderFor(rows: unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/from public\.skills\b/.test(sql)) throw new Error("LOCAL_SKILL_READ");
      if (sql.includes("public.mcp_skills")) return rows;
      return [];
    }),
  };
  const loader = new SkillRuntimeLoader(dataSource as never, {} as never);
  return { loader, calls };
}

describe("MCP-only skill runtime", () => {
  it("searches stored MCP skills and never the local catalogue", async () => {
    const { loader, calls } = loaderFor([
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "informasi",
        description: "Panduan informasi",
        institution_name: "PPID",
      },
    ]);

    const results = await loader.search({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: "00000000-0000-4000-8000-000000000003",
      query: "informasi",
    });

    expect(results).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "informasi",
        institution: "PPID",
        summary: "Panduan informasi",
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("public.mcp_skills");
    expect(calls[0]?.sql).toContain("s.revision = c.discovery_revision");
    expect(calls[0]?.sql).not.toContain("public.skills");
  });

  it("cannot load a local package id as a skill entry", async () => {
    const { loader, calls } = loaderFor([]);
    const entry = await loader.loadEntry({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: null,
      skillId: "00000000-0000-4000-8000-000000000001",
    });

    expect(entry).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("public.mcp_skills");
    expect(calls[0]?.sql).not.toContain("public.skills");
  });
});
