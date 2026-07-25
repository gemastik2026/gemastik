import { describe, expect, it, vi } from "vitest";
import { createEvaluationControlService } from "@/lib/skill-evaluations/control";
import type { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";
import type { SessionCreated } from "@/lib/skill-evaluations/contracts";

const testSessionId = "00000000-0000-4000-8000-000000000001";
const testInstitutionId = "00000000-0000-4000-8000-000000000002";
const testAgentId = "00000000-0000-4000-8000-000000000003";
const testSkillId = "00000000-0000-4000-8000-000000000004";
const testSkillRevisionId = "00000000-0000-4000-8000-000000000005";
const testWorkspaceKey = "derived-workspace-key";
const testCallbackToken = "test-callback-token-value";

const makeDeps = (overrides: Record<string, unknown> = {}) => {
  const client = {
    create: vi.fn().mockResolvedValue({
      sessionId: testSessionId,
      apiVersion: "1",
      status: "created" as const,
    }),
  } as unknown as SkillEvaluatorClient;

  return {
    client,
    authorize: vi.fn(),
    getAgent: vi.fn().mockResolvedValue({
      id: testAgentId,
      institutionId: testInstitutionId,
      name: "Test Agent",
    }),
    getSkillRevision: vi.fn().mockResolvedValue({
      id: testSkillRevisionId,
      skillId: testSkillId,
      agentId: testAgentId,
    }),
    getSkill: vi.fn().mockResolvedValue({
      id: testSkillId,
      name: "Test Skill",
      agentId: testAgentId,
    }),
    deriveWorkspaceKey: vi.fn().mockReturnValue(testWorkspaceKey),
    mintCallbackToken: vi.fn().mockReturnValue(testCallbackToken),
    now: vi.fn().mockReturnValue(new Date("2026-07-25T00:00:00Z")),
    ...overrides,
  };
};

describe("EvaluationControlService", () => {
  it("derives scope server-side from agent and institution", async () => {
    const deps = makeDeps();
    const service = createEvaluationControlService(deps);

    const result = await service.createSession(
      { role: "platform_admin", sub: "admin-user" } as never,
      testInstitutionId,
      testAgentId,
      testSkillRevisionId,
    );

    expect(deps.deriveWorkspaceKey).toHaveBeenCalledWith(
      testInstitutionId,
      testAgentId,
    );
    expect(deps.client.create).toHaveBeenCalledWith(
      testWorkspaceKey,
      expect.objectContaining({
        institutionId: testInstitutionId,
        agentId: testAgentId,
        skillRevisionId: testSkillRevisionId,
      }),
    );
    expect(result.sessionId).toBe(testSessionId);
  });

  it("mints callback token without including credentials in response", async () => {
    const deps = makeDeps();
    const service = createEvaluationControlService(deps);
    const expiry = Date.now() + 3600_000;
    deps.now.mockReturnValue(new Date(expiry - 3600_000));
    deps.mintCallbackToken.mockImplementation(
      (claims: { expiresAt: number }) => {
        return `tok_${claims.expiresAt}`;
      },
    );

    const result = await service.createSession(
      { role: "platform_admin", sub: "admin-user" } as never,
      testInstitutionId,
      testAgentId,
      testSkillRevisionId,
    );

    expect(deps.mintCallbackToken).toHaveBeenCalled();
    const json = JSON.stringify(result);
    expect(json).not.toContain("signingSecret");
    expect(json).not.toContain("token");
    expect(json).not.toContain("secret");
  });

  it("rejects skill outside guarded agent scope", async () => {
    const deps = makeDeps({
      getSkill: vi.fn().mockResolvedValue({
        id: testSkillId,
        name: "Other Skill",
        agentId: "00000000-0000-4000-8000-999999999999",
      }),
    });
    const service = createEvaluationControlService(deps);

    await expect(
      service.createSession(
        { role: "platform_admin", sub: "admin-user" } as never,
        testInstitutionId,
        testAgentId,
        testSkillRevisionId,
      ),
    ).rejects.toThrow("SKILL_EVALUATION_SCOPE");
  });

  it("rejects skill revision that references a different agent", async () => {
    const deps = makeDeps({
      getSkillRevision: vi.fn().mockResolvedValue({
        id: testSkillRevisionId,
        skillId: testSkillId,
        agentId: "00000000-0000-4000-8000-999999999999",
      }),
    });
    const service = createEvaluationControlService(deps);

    await expect(
      service.createSession(
        { role: "platform_admin", sub: "admin-user" } as never,
        testInstitutionId,
        testAgentId,
        testSkillRevisionId,
      ),
    ).rejects.toThrow("SKILL_EVALUATION_SCOPE");
  });

  it("rejects when agent institution does not match", async () => {
    const deps = makeDeps({
      getAgent: vi.fn().mockResolvedValue({
        id: testAgentId,
        institutionId: "99999999-0000-4000-8000-000000000099",
        name: "Wrong Institution Agent",
      }),
    });
    const service = createEvaluationControlService(deps);

    await expect(
      service.createSession(
        { role: "platform_admin", sub: "admin-user" } as never,
        testInstitutionId,
        testAgentId,
        testSkillRevisionId,
      ),
    ).rejects.toThrow("SKILL_EVALUATION_SCOPE");
  });

  it("authorizes the actor before creating session", async () => {
    const deps = makeDeps();
    const service = createEvaluationControlService(deps);
    const actor = { role: "platform_admin", sub: "admin-user" } as never;

    await service.createSession(
      actor,
      testInstitutionId,
      testAgentId,
      testSkillRevisionId,
    );

    expect(deps.authorize).toHaveBeenCalledWith(actor, testInstitutionId);
  });
});
