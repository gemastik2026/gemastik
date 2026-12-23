import { beforeEach, describe, expect, it, vi } from "vitest";
import { requiredValue } from "../helpers/http";

type TestToolInput = {
  connectionId: string;
  toolId: string;
  input: Record<string, unknown>;
  idempotencyKey?: string | undefined;
};

const mocks = vi.hoisted(() => ({
  requireInstitutionManagementContext: vi.fn(),
  saveConnection: vi.fn(),
  checkConnection: vi.fn(),
  discoverConnectionTools: vi.fn(),
  testTool: vi.fn<(context: unknown, input: TestToolInput) => Promise<unknown>>(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/access", () => ({
  requireInstitutionManagementContext: mocks.requireInstitutionManagementContext,
}));
vi.mock("@/lib/mcp/action-service", () => ({
  saveConnection: mocks.saveConnection,
  checkConnection: mocks.checkConnection,
  discoverConnectionTools: mocks.discoverConnectionTools,
  testTool: mocks.testTool,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  discoverToolsAction,
  saveConnectionAction,
  testToolAction,
} from "@/app/(management)/workspace/[institutionSlug]/mcp/actions";

const actorId = "00000000-0000-4000-8000-000000000401";
const institutionId = "00000000-0000-4000-8000-000000000402";
const connectionId = "00000000-0000-4000-8000-000000000403";
const toolId = "00000000-0000-4000-8000-000000000405";

const management = {
  kind: "institution_admin" as const,
  actorId,
  scope: { kind: "institution" as const, institutionId, institutionSlug: "ppid" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireInstitutionManagementContext.mockResolvedValue(management);
});

describe("MCP server actions", () => {
  it("authenticates internally and overwrites the management context", async () => {
    mocks.saveConnection.mockResolvedValue({ id: connectionId });
    await saveConnectionAction("ppid", {
      name: "PPID",
      endpoint: "https://mcp.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.requireInstitutionManagementContext).toHaveBeenCalledWith("ppid");
    expect(mocks.saveConnection).toHaveBeenCalledWith(
      { management },
      {
        name: "PPID",
        endpoint: "https://mcp.example.test/mcp",
        authType: "none",
        referenceAdapter: false,
      },
    );
  });

  it("returns an actionable failure instead of throwing when the API rejects the endpoint", async () => {
    mocks.saveConnection.mockRejectedValue(
      new Error("Endpoint MCP harus HTTPS dan tidak boleh mengarah ke loopback."),
    );

    const result = await saveConnectionAction("ppid", {
      name: "QA-1409-X7-A",
      endpoint: "http://example.com/bukan-mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(result).toEqual({
      ok: false,
      message: "Endpoint MCP harus HTTPS dan tidak boleh mengarah ke loopback.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects malformed input without calling the API", async () => {
    const result = await saveConnectionAction("ppid", {
      name: "QA-1409-X7-A",
      endpoint: "bukan-url",
      authType: "none",
      referenceAdapter: false,
    });

    expect(result).toEqual({
      ok: false,
      message: "Nama dan endpoint wajib diisi dengan format yang benar.",
    });
    expect(mocks.saveConnection).not.toHaveBeenCalled();
  });

  it("runs health first and preserves discovery when unhealthy", async () => {
    mocks.checkConnection.mockResolvedValue({
      status: "unhealthy",
      checkedAt: "2026-07-19T00:00:00.000Z",
      metadata: { error: "MCP request failed" },
    });

    const result = await discoverToolsAction("ppid", connectionId);

    expect(mocks.requireInstitutionManagementContext).toHaveBeenCalledWith("ppid");
    expect(mocks.discoverConnectionTools).not.toHaveBeenCalled();
    expect(result).toMatchObject({ health: { status: "unhealthy" }, discovery: null });
  });

  it("generates and forwards a fresh authoritative idempotency UUID", async () => {
    mocks.testTool.mockResolvedValue({ status: "unknown", retryable: false });
    await testToolAction("ppid", { connectionId, toolId, input: {} });

    expect(mocks.requireInstitutionManagementContext).toHaveBeenCalledWith("ppid");
    expect(mocks.testTool).toHaveBeenCalledTimes(1);
    const [context, payload] = requiredValue(mocks.testTool.mock.calls[0]);
    expect(context).toEqual({ management });
    expect(payload).toEqual({
      connectionId,
      toolId,
      input: {},
      idempotencyKey: requiredValue(payload.idempotencyKey),
    });
    expect(payload.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("reuses an explicit schema-valid UUID for reference-adapter replay testing", async () => {
    const idempotencyKey = "00000000-0000-4000-8000-000000000017";
    mocks.testTool.mockResolvedValue({ status: "success", retryable: false });
    await testToolAction("ppid", { connectionId, toolId, input: { idempotencyKey } });

    expect(mocks.testTool).toHaveBeenCalledWith(
      { management },
      {
        connectionId,
        toolId,
        input: { idempotencyKey },
        idempotencyKey,
      },
    );
  });
});
