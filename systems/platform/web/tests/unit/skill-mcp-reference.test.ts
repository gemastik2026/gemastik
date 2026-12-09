import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import { queryMcpReference, type McpReferenceQueryPort } from "@/lib/skills/mcp-reference";

const actorId = "00000000-0000-4000-8000-000000000002";
const alphaId = "00000000-0000-4000-8000-000000000101";
const betaId = "00000000-0000-4000-8000-000000000102";

const platformOwner: ResourceOwnerSummary = {
  ownerScope: "platform",
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};

const alphaOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: alphaId,
  institutionSlug: "alpha",
  institutionName: "Alpha",
  institutionStatus: "active",
};

const betaOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: betaId,
  institutionSlug: "beta",
  institutionName: "Beta",
  institutionStatus: "inactive",
};

const platformManagement = createPlatformManagementContext({
  id: actorId,
  email: "platform@example.test",
  displayName: "Platform",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

const alphaMembership = {
  institutionId: alphaId,
  institutionSlug: "alpha",
  institutionName: "Alpha",
  institutionLogoUrl: "",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};

const alphaActor: VerifiedActor = {
  id: actorId,
  email: "alpha@example.test",
  displayName: "Alpha admin",
  globalRole: null,
  disabled: false,
  memberships: [alphaMembership],
};

const alphaManagement = createInstitutionManagementContext(
  {
    actor: alphaActor,
    membership: alphaMembership,
  },
  "alpha",
);

function connection(
  id: string,
  name: string,
  owner: ResourceOwnerSummary,
  health: "healthy" | "unhealthy" | "unknown" = "healthy",
) {
  return { id, name, owner, health };
}

function port(): McpReferenceQueryPort {
  return {
    listConnections: vi
      .fn()
      .mockResolvedValue([
        connection("00000000-0000-4000-8000-000000000201", "Platform Search", platformOwner),
        connection("00000000-0000-4000-8000-000000000202", "Alpha Records", alphaOwner),
        connection("00000000-0000-4000-8000-000000000203", "Beta Records", betaOwner, "unhealthy"),
      ]),
    listTools: vi.fn().mockImplementation(async (connectionIds: string[]) =>
      connectionIds.map((connectionId, index) => ({
        id: `00000000-0000-4000-8000-00000000030${index + 1}`,
        connectionId,
        name: `tool_${index + 1}`,
        description: "Read-only reference",
        inputSchema: { type: "object" },
      })),
    ),
  };
}

describe("queryMcpReference", () => {
  it("returns all permitted Platform references with active and inactive owner labels", async () => {
    const queryPort = port();

    const result = await queryMcpReference(platformManagement, queryPort);

    expect(queryPort.listConnections).toHaveBeenCalledWith({ kind: "all" });
    expect(result).toHaveLength(3);
    expect(result.map((item) => item.owner)).toEqual([platformOwner, alphaOwner, betaOwner]);
    expect(result[2]).toMatchObject({
      health: "unhealthy",
      owner: { institutionName: "Beta", institutionStatus: "inactive" },
    });
  });

  it("returns only the verified workspace owner's references", async () => {
    const queryPort = port();

    const result = await queryMcpReference(alphaManagement, queryPort);

    expect(queryPort.listConnections).toHaveBeenCalledWith({
      kind: "institution",
      institutionId: alphaId,
    });
    expect(result).toEqual([
      expect.objectContaining({
        name: "Alpha Records",
        owner: alphaOwner,
      }),
    ]);
    expect(queryPort.listTools).toHaveBeenCalledWith(["00000000-0000-4000-8000-000000000202"]);
  });

  it("returns only active tool DTO fields supplied by the query port", async () => {
    const queryPort = port();
    const result = await queryMcpReference(alphaManagement, queryPort);

    expect(result[0].tools[0]).toEqual({
      id: "00000000-0000-4000-8000-000000000301",
      name: "tool_1",
      description: "Read-only reference",
      inputSchema: { type: "object" },
    });
    expect(result[0].tools[0]).not.toHaveProperty("encryptedCredential");
  });

  it("fails closed for a fabricated management context", async () => {
    await expect(
      queryMcpReference(
        {
          kind: "platform_admin",
          actorId,
          createScope: { kind: "platform" },
        },
        port(),
      ),
    ).rejects.toThrow("MANAGEMENT_CONTEXT_INVALID");
  });
});
