import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest: mocks.apiServerRequest }));
vi.mock("@/lib/mcp/queries", () => ({
  getMcpConnectionPage: vi.fn(),
  mcpApiPath: (management: string) => `/api/${management}`,
}));

import { saveConnection } from "@/lib/mcp/action-service";

const ctx = {
  management: {
    kind: "platform_admin" as const,
    actorId: "00000000-0000-4000-8000-000000000001",
    createScope: { kind: "platform" as const },
  },
};

describe("MCP connection action errors", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the neutral endpoint-registration message", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: false,
      status: 409,
      error: "MCP_ENDPOINT_ALREADY_REGISTERED",
      data: null,
    });
    await expect(
      saveConnection(ctx, {
        name: "Duplikat",
        endpoint: "https://mcp.example.test/mcp",
        authType: "none",
        referenceAdapter: false,
      }),
    ).rejects.toThrow(
      "Endpoint ini sudah terdaftar. Gunakan koneksi yang ada atau pilih endpoint lain.",
    );
  });

  it("keeps the name conflict message", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: false,
      status: 409,
      error: "MCP_CONNECTION_NAME_CONFLICT",
      data: null,
    });
    await expect(
      saveConnection(ctx, {
        name: "Duplikat",
        endpoint: "https://mcp.example.test/mcp",
        authType: "none",
        referenceAdapter: false,
      }),
    ).rejects.toThrow("Nama koneksi sudah dipakai pada pemilik ini.");
  });
});
