import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createMcpToolMappingService } from "@/lib/mcp/service";

const institutionId = "00000000-0000-4000-8000-000000000301";
const connectionId = "00000000-0000-4000-8000-000000000302";
const skillId = "00000000-0000-4000-8000-000000000303";
const toolId = "00000000-0000-4000-8000-000000000304";

function port(overrides?: { skillIds?: string[]; toolIds?: string[] }) {
  return {
    findSkillIds: vi.fn().mockResolvedValue(overrides?.skillIds ?? [skillId]),
    findToolIds: vi.fn().mockResolvedValue(overrides?.toolIds ?? [toolId]),
    replaceMappings: vi.fn().mockResolvedValue(undefined),
  };
}

describe("createMcpToolMappingService", () => {
  it("rejects a mutation mapping without explicit confirmation", async () => {
    const persistence = port();
    const service = createMcpToolMappingService(persistence);

    await expect(service.save({
      institutionId,
      connectionId,
      mappings: [{ skillId, toolId, isRequired: false, isMutation: true, requiresConfirmation: false }],
    })).rejects.toThrow("Tool mutasi wajib memerlukan konfirmasi.");
    expect(persistence.replaceMappings).not.toHaveBeenCalled();
  });

  it("refuses tools or skills outside the guarded institution and connection", async () => {
    const persistence = port({ toolIds: [] });
    const service = createMcpToolMappingService(persistence);

    await expect(service.save({
      institutionId,
      connectionId,
      mappings: [{ skillId, toolId, isRequired: false, isMutation: false, requiresConfirmation: false }],
    })).rejects.toThrow("Tool atau skill tidak berada dalam instansi yang diizinkan.");
    expect(persistence.findToolIds).toHaveBeenCalledWith(institutionId, connectionId, [toolId]);
    expect(persistence.replaceMappings).not.toHaveBeenCalled();
  });

  it("persists only validated scoped mappings", async () => {
    const persistence = port();
    const service = createMcpToolMappingService(persistence);
    const mappings = [{ skillId, toolId, isRequired: true, isMutation: true, requiresConfirmation: true }];

    await service.save({ institutionId, connectionId, mappings });

    expect(persistence.findSkillIds).toHaveBeenCalledWith(institutionId, [skillId]);
    expect(persistence.findToolIds).toHaveBeenCalledWith(institutionId, connectionId, [toolId]);
    expect(persistence.replaceMappings).toHaveBeenCalledWith(institutionId, connectionId, mappings);
  });

  it("rejects duplicate skill and tool pairs before persistence", async () => {
    const persistence = port();
    const service = createMcpToolMappingService(persistence);
    const mapping = { skillId, toolId, isRequired: false, isMutation: false, requiresConfirmation: false };

    await expect(service.save({ institutionId, connectionId, mappings: [mapping, mapping] }))
      .rejects.toThrow("Pemetaan tool yang sama tidak boleh duplikat.");
    expect(persistence.replaceMappings).not.toHaveBeenCalled();
  });
});

describe("replace_mcp_tool_mappings migration", () => {
  it("replaces scoped mappings transactionally through a service-role-only RPC", () => {
    const sql = readFileSync(path.resolve("supabase/migrations/20260719122104_replace_mcp_tool_mappings.sql"), "utf8").toLowerCase();
    expect(sql).toContain("create or replace function public.replace_mcp_tool_mappings");
    expect(sql).toContain("for update");
    expect(sql).toContain("delete from public.skill_mcp_tools");
    expect(sql).toContain("insert into public.skill_mcp_tools");
    expect(sql).toContain("security definer");
    expect(sql).toContain("member.role = 'institution_admin'");
    expect(sql).toContain("profile.disabled_at is null");
    expect(sql).toContain("grant execute on function public.replace_mcp_tool_mappings(uuid, uuid, uuid, jsonb) to service_role");
    expect(sql).toContain("revoke all on function public.replace_mcp_tool_mappings(uuid, uuid, uuid, jsonb) from public, anon, authenticated");
  });
});
