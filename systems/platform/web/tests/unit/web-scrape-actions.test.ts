import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAgentInvariantError } from "@/lib/agents/workspace-agent";

const mocks = vi.hoisted(() => ({
  requireInstitutionAdmin: vi.fn(),
  getWorkspaceAgent: vi.fn(),
  createConfig: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/access", () => ({
  requireInstitutionAdmin: mocks.requireInstitutionAdmin,
}));
vi.mock("@/lib/agents/workspace-agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agents/workspace-agent")>();
  return { ...actual, getWorkspaceAgent: mocks.getWorkspaceAgent };
});
vi.mock("@/lib/web-scraping/repository", () => ({
  createWebScrapeRepository: () => ({ createConfig: mocks.createConfig }),
}));

import { createConfigurationAction } from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions";

const actorId = "00000000-0000-4000-8000-000000000201";
const institutionId = "00000000-0000-4000-8000-000000000202";
const agentId = "00000000-0000-4000-8000-000000000203";
const configId = "00000000-0000-4000-8000-000000000204";
const input = {
  name: "PPID Scrape",
  operation: "scrape",
  seedUrls: ["https://ppid.example.go.id/"],
  allowedDomains: ["ppid.example.go.id"],
  includePaths: [],
  excludePaths: [],
  maxPages: null,
  maxDepth: null,
  maxItems: null,
  maxDocumentBytes: 10_485_760,
  oldestContentDate: null,
  assetTypes: ["pdf"],
  noiseSelectors: [],
  candidateRetentionDays: 30,
  scheduleCron: null,
  timezone: "Asia/Jakarta",
  authenticationMode: "public",
} as const;

describe("web scrape create action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireInstitutionAdmin.mockResolvedValue({
      actor: { id: actorId },
      membership: { institutionId },
    });
    mocks.getWorkspaceAgent.mockResolvedValue({ id: agentId, name: "PPID" });
    mocks.createConfig.mockResolvedValue(configId);
  });

  it("authorizes then injects the singleton agent", async () => {
    const result = await createConfigurationAction("ppid", input);
    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.getWorkspaceAgent).toHaveBeenCalledWith(institutionId);
    expect(mocks.createConfig).toHaveBeenCalledWith({
      actorId,
      institutionId,
      config: { ...input, targetAgentId: agentId },
    });
    expect(result).toMatchObject({ status: "success", data: { id: configId } });
  });

  it("rejects a browser-supplied target before persistence", async () => {
    const result = await createConfigurationAction("ppid", {
      ...input,
      targetAgentId: "00000000-0000-4000-8000-000000000299",
    });
    expect(result.status).toBe("validation");
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("maps missing or duplicate agents to an invariant domain failure", async () => {
    mocks.getWorkspaceAgent.mockRejectedValue(
      new WorkspaceAgentInvariantError(institutionId, 0),
    );
    const result = await createConfigurationAction("ppid", input);
    expect(result).toMatchObject({
      status: "blocked",
      message: expect.stringMatching(/exactly one agent|tepat satu agent/i),
    });
  });
});
