import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireInstitutionAdmin: vi.fn(),
  saveConnection: vi.fn(),
  checkConnection: vi.fn(),
  discoverConnectionTools: vi.fn(),
  saveToolMappings: vi.fn(),
  testTool: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/access", () => ({ requireInstitutionAdmin: mocks.requireInstitutionAdmin }));
vi.mock("@/lib/mcp/service", () => ({
  saveConnection: mocks.saveConnection,
  checkConnection: mocks.checkConnection,
  discoverConnectionTools: mocks.discoverConnectionTools,
  saveToolMappings: mocks.saveToolMappings,
  testTool: mocks.testTool,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  discoverToolsAction,
  saveConnectionAction,
  saveToolMappingsAction,
  testToolAction,
} from "@/app/(management)/workspace/[institutionSlug]/mcp/actions";

const actorId = "00000000-0000-4000-8000-000000000401";
const institutionId = "00000000-0000-4000-8000-000000000402";
const connectionId = "00000000-0000-4000-8000-000000000403";
const skillId = "00000000-0000-4000-8000-000000000404";
const toolId = "00000000-0000-4000-8000-000000000405";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireInstitutionAdmin.mockResolvedValue({ actor: { id: actorId }, membership: { institutionId } });
});

describe("MCP server actions", () => {
  it("authenticates internally and overwrites connection actor/institution scope", async () => {
    mocks.saveConnection.mockResolvedValue({ id: connectionId });
    await saveConnectionAction("ppid", {
      name: "PPID",
      endpoint: "https://mcp.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.saveConnection).toHaveBeenCalledWith({
      actorId,
      institutionId,
      name: "PPID",
      endpoint: "https://mcp.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });
  });

  it("runs health first and preserves discovery when unhealthy", async () => {
    mocks.checkConnection.mockResolvedValue({ status: "unhealthy", checkedAt: "2026-07-19T00:00:00.000Z", metadata: { error: "MCP request failed" } });

    const result = await discoverToolsAction("ppid", connectionId);

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.discoverConnectionTools).not.toHaveBeenCalled();
    expect(result).toMatchObject({ health: { status: "unhealthy" }, discovery: null });
  });

  it("passes only guarded scope to mapping persistence", async () => {
    const mappings = [{ skillId, toolId, isRequired: false, isMutation: true, requiresConfirmation: true }];
    await saveToolMappingsAction("ppid", connectionId, mappings);

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.saveToolMappings).toHaveBeenCalledWith({ actorId, institutionId, connectionId, mappings });
  });

  it("generates and forwards a fresh authoritative idempotency UUID", async () => {
    mocks.testTool.mockResolvedValue({ status: "unknown", retryable: false });
    await testToolAction("ppid", { skillId, toolId, input: {}, confirmed: true });

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.testTool).toHaveBeenCalledWith({
      actorId,
      institutionId,
      skillId,
      toolId,
      input: {},
      confirmed: true,
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    });
  });

  it("reuses an explicit schema-valid UUID for reference-adapter replay testing", async () => {
    const idempotencyKey = "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a";
    mocks.testTool.mockResolvedValue({ status: "success", retryable: false });
    await testToolAction("ppid", { skillId, toolId, input: { idempotencyKey }, confirmed: true });

    expect(mocks.testTool).toHaveBeenCalledWith(expect.objectContaining({
      actorId, institutionId, skillId, toolId, idempotencyKey,
    }));
  });
});
