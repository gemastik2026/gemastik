import { describe, expect, it, vi } from "vitest";
import { createSandboxOrchestrator, type SandboxPorts } from "@/lib/sandbox/orchestrator";
import type { StoredSandboxRun } from "@/lib/sandbox/types";

const ids = {
  actor: "00000000-0000-4000-8000-000000000301",
  institution: "00000000-0000-4000-8000-000000000302",
  otherInstitution: "00000000-0000-4000-8000-000000000399",
  agent: "00000000-0000-4000-8000-000000000303",
  skill: "00000000-0000-4000-8000-000000000304",
  source: "00000000-0000-4000-8000-000000000305",
  readTool: "00000000-0000-4000-8000-000000000306",
  mutationTool: "00000000-0000-4000-8000-000000000307",
  run: "00000000-0000-4000-8000-000000000308",
  key: "00000000-0000-4000-8000-000000000309",
  snapshotSource: "00000000-0000-4000-8000-000000000310",
  snapshotScenario: "00000000-0000-4000-8000-000000000312",
};

function target(overrides: Record<string, unknown> = {}) {
  return {
    institutionId: ids.institution,
    agentId: ids.agent,
    target: "draft" as const,
    versionId: null,
    agent: {
      id: ids.agent,
      institutionId: ids.institution,
      name: "PPID",
      description: "Layanan informasi",
      instructions: "Gunakan sumber resmi.",
      fallbackMessage: "Informasi belum tersedia dari sumber resmi.",
      knowledgeSourceIds: [],
      skills: [{ id: ids.skill, name: "Permohonan", description: "Prosedur", instructions: "Pakai bukti", active: true, knowledgeSourceIds: [] }],
    },
    tools: [
      { id: ids.readTool, skillId: ids.skill, name: "validate", description: "Validasi", inputSchema: { type: "object" }, active: true, mutation: false, requiresConfirmation: false },
      { id: ids.mutationTool, skillId: ids.skill, name: "create", description: "Buat", inputSchema: { type: "object", required: ["idempotencyKey"], properties: { idempotencyKey: { type: "string", pattern: "^[0-9a-f-]{36}$" } } }, active: true, mutation: true, requiresConfirmation: true },
    ],
    scenario: null,
    ...overrides,
  };
}

function harness(options: {
  decision?: Record<string, unknown>;
  chunks?: Array<Record<string, unknown>>;
  loadedTarget?: ReturnType<typeof target>;
  callStatus?: "success" | "error" | "unknown";
  confirmationAnswer?: { response: string; citedSourceIds: string[] };
} = {}) {
  const saved = new Map<string, StoredSandboxRun>();
  let generateCalls = 0;
  const ports: SandboxPorts = {
    newRunId: () => ids.run,
    now: () => 1_000,
    loadTarget: vi.fn().mockResolvedValue(options.loadedTarget ?? target()),
    generate: vi.fn().mockImplementation(async () => {
      generateCalls += 1;
      if (generateCalls === 1) return JSON.stringify(options.decision ?? {
        skillId: ids.skill, procedural: true, answerIntent: "Jelaskan prosedur", toolRequest: null,
      });
      return JSON.stringify(options.confirmationAnswer ?? { response: "Ikuti SOP resmi [sumber].", citedSourceIds: [ids.source] });
    }),
    retrieve: vi.fn().mockResolvedValue({
      chunks: options.chunks ?? [{ chunkId: "chunk-1", sourceId: ids.source, sourceTitle: "SOP", content: "Langkah resmi", location: { page: 1 }, similarity: 0.91 }],
      citations: [{ sourceId: ids.source, title: "SOP", location: { page: 1 } }],
    }),
    callTool: vi.fn().mockResolvedValue(options.callStatus === "unknown"
      ? { status: "unknown", retryable: false, verificationHint: "Verify externally." }
      : { status: options.callStatus ?? "success", result: { ok: true }, retryable: false }),
    saveRun: vi.fn().mockImplementation(async (run) => { saved.set(run.runId, structuredClone(run)); }),
    loadRun: vi.fn().mockImplementation(async ({ runId }) => saved.get(runId) ?? null),
    claimMutation: vi.fn().mockImplementation(async ({ runId }) => {
      const run = saved.get(runId);
      if (!run || run.status !== "confirmation_required") return null;
      const claimed: StoredSandboxRun = {
        ...run,
        status: "unknown",
        error: { code: "MCP_RESULT_UNKNOWN", message: "Verifikasi eksternal.", subsystem: "mcp" },
      };
      saved.set(runId, claimed);
      return claimed;
    }),
    finishRun: vi.fn().mockImplementation(async (run) => { saved.set(run.runId, structuredClone(run)); }),
    updateScenario: vi.fn().mockResolvedValue(undefined),
    appendAudit: vi.fn().mockResolvedValue(undefined),
  };
  return { ...createSandboxOrchestrator(ports), ports, saved, get generateCalls() { return generateCalls; } };
}

const baseInput = { actorId: ids.actor, institutionId: ids.institution, agentId: ids.agent, target: "draft" as const, input: "Bagaimana prosedurnya?" };

describe("sandbox orchestration", () => {
  it("rejects tenant and agent scope mismatches before AI, retrieval, or tool network", async () => {
    const sandbox = harness({ loadedTarget: target({ institutionId: ids.otherInstitution }) });
    await expect(sandbox.runSandbox(baseInput)).rejects.toThrow("AGENT_SCOPE_MISMATCH");
    expect(sandbox.ports.generate).not.toHaveBeenCalled();
    expect(sandbox.ports.retrieve).not.toHaveBeenCalled();
    expect(sandbox.ports.callTool).not.toHaveBeenCalled();
  });

  it("passes immutable active-version source IDs to retrieval instead of consulting live mappings", async () => {
    const sandbox = harness({ loadedTarget: target({
      target: "active_version",
      versionId: "00000000-0000-4000-8000-000000000311",
      agent: {
        ...target().agent,
        knowledgeSourceIds: [ids.snapshotSource],
        skills: [{ ...target().agent.skills[0], knowledgeSourceIds: [ids.source] }],
      },
    }) });
    await sandbox.runSandbox({ ...baseInput, target: "active_version" });
    expect(sandbox.ports.retrieve).toHaveBeenCalledWith(expect.objectContaining({
      sourceIds: [ids.snapshotSource, ids.source],
      query: baseInput.input,
    }));
  });

  it("retrieves against the original user input instead of the classifier summary", async () => {
    const sandbox = harness({ decision: {
      skillId: ids.skill,
      procedural: true,
      answerIntent: "Jawab berdasarkan evidence yang tersedia.",
      toolRequest: null,
    } });

    await sandbox.runSandbox(baseInput);

    expect(sandbox.ports.retrieve).toHaveBeenCalledWith(expect.objectContaining({ query: baseInput.input }));
  });

  it("uses the fallback after classification when a procedural answer has no evidence", async () => {
    const sandbox = harness({ chunks: [] });
    const result = await sandbox.runSandbox(baseInput);
    expect(result.status).toBe("completed");
    expect(result.response).toBe("Informasi belum tersedia dari sumber resmi.");
    expect(sandbox.generateCalls).toBe(1);
  });

  it("evaluates an immutable snapshot scenario without updating a live draft scenario", async () => {
    const snapshotAssertions = { citationRequired: true, expectedSkillId: ids.skill, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" as const };
    const sandbox = harness({ loadedTarget: target({
      target: "active_version",
      versionId: "00000000-0000-4000-8000-000000000311",
      scenario: { id: ids.snapshotScenario, assertions: snapshotAssertions },
    }) });
    const result = await sandbox.runSandbox({
      ...baseInput,
      target: "active_version",
      scenarioId: ids.snapshotScenario,
    });
    expect(result.assertions).toMatchObject({ passed: true });
    expect(sandbox.ports.saveRun).toHaveBeenCalledWith(expect.objectContaining({
      target: "active_version",
      scenarioId: ids.snapshotScenario,
      assertions: expect.objectContaining({ passed: true }),
    }));
    expect(sandbox.ports.updateScenario).not.toHaveBeenCalled();
  });

  it("continues updating last_run_id for a live draft scenario", async () => {
    const sandbox = harness({ loadedTarget: target({
      scenario: { id: ids.snapshotScenario, assertions: { citationRequired: true, expectedSkillId: ids.skill, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" } },
    }) });
    await sandbox.runSandbox({ ...baseInput, scenarioId: ids.snapshotScenario });
    expect(sandbox.ports.updateScenario).toHaveBeenCalledWith({
      institutionId: ids.institution,
      scenarioId: ids.snapshotScenario,
      runId: ids.run,
    });
  });

  it("answers procedural requests only with validated citations", async () => {
    const sandbox = harness();
    const result = await sandbox.runSandbox(baseInput);
    expect(result.status).toBe("completed");
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]).toMatchObject({ sourceId: ids.source });
  });

  it("denies an unmapped tool before network", async () => {
    const sandbox = harness({ decision: { skillId: ids.skill, procedural: false, answerIntent: "Jawab", toolRequest: { name: "unmapped", input: {} } } });
    const result = await sandbox.runSandbox(baseInput);
    expect(result.toolTrace[0]).toMatchObject({ decision: "denied", reason: "TOOL_NOT_MAPPED" });
    expect(result.status).toBe("failed");
    expect(sandbox.ports.generate).toHaveBeenCalledTimes(1);
    expect(sandbox.ports.retrieve).not.toHaveBeenCalled();
    expect(sandbox.ports.callTool).not.toHaveBeenCalled();
  });

  it.each([
    ["inactive", target({ tools: target().tools.map((tool) => tool.name === "validate" ? { ...tool, active: false } : tool) }), { name: "validate", input: {} }, "TOOL_INACTIVE"],
    ["schema-invalid", target({ tools: target().tools.map((tool) => tool.name === "validate" ? { ...tool, inputSchema: { type: "object", required: ["requiredValue"] } } : tool) }), { name: "validate", input: {} }, "TOOL_SCHEMA_INVALID"],
  ])("stops %s tool decisions before retrieval or answer generation", async (_name, loadedTarget, toolRequest, reason) => {
    const sandbox = harness({ loadedTarget, decision: { skillId: ids.skill, procedural: false, answerIntent: "Jawab", toolRequest } });
    const result = await sandbox.runSandbox(baseInput);
    expect(result).toMatchObject({ status: "failed", toolTrace: [expect.objectContaining({ decision: "denied", reason })] });
    expect(sandbox.ports.generate).toHaveBeenCalledTimes(1);
    expect(sandbox.ports.retrieve).not.toHaveBeenCalled();
    expect(sandbox.ports.callTool).not.toHaveBeenCalled();
  });

  it("persists a mutation as confirmation-required without dispatching it", async () => {
    const sandbox = harness({ decision: { skillId: ids.skill, procedural: false, answerIntent: "Buat", toolRequest: { name: "create", input: { value: "x" } } } });
    const result = await sandbox.runSandbox(baseInput);
    expect(result.status).toBe("confirmation_required");
    expect(result.toolTrace[0]).toMatchObject({ decision: "pending", toolId: ids.mutationTool });
    expect(sandbox.ports.callTool).not.toHaveBeenCalled();
  });

  it("confirms one mutation once and returns the same terminal result on repeat", async () => {
    const sandbox = harness({ decision: { skillId: ids.skill, procedural: false, answerIntent: "Buat", toolRequest: { name: "create", input: { value: "x" } } } });
    await sandbox.runSandbox(baseInput);
    const confirmed = await sandbox.confirmSandboxMutation({ actorId: ids.actor, institutionId: ids.institution, runId: ids.run, idempotencyKey: ids.key });
    const repeated = await sandbox.confirmSandboxMutation({ actorId: ids.actor, institutionId: ids.institution, runId: ids.run, idempotencyKey: ids.key });
    expect(confirmed.toolTrace[0]).toMatchObject({ decision: "called", status: "success" });
    expect(confirmed.citations).toEqual([expect.objectContaining({ sourceId: ids.source })]);
    expect(repeated).toEqual(confirmed);
    expect(sandbox.ports.callTool).toHaveBeenCalledTimes(1);
  });

  it("dispatches canonical long and sensitive mutation arguments while persisting only a redacted trace", async () => {
    const canonical = {
      notes: "x".repeat(4_000),
      values: Array.from({ length: 75 }, (_, index) => ({ index, value: `item-${index}` })),
      apiToken: "canonical-sensitive-token",
      genericMessage: "Bearer canonical-bearer-value",
    };
    const sandbox = harness({ decision: {
      skillId: ids.skill,
      procedural: false,
      answerIntent: "Buat",
      toolRequest: { name: "create", input: canonical },
    } });
    const pending = await sandbox.runSandbox(baseInput);
    expect(JSON.stringify(pending.toolTrace)).not.toContain("canonical-sensitive-token");
    expect(JSON.stringify(pending.toolTrace)).not.toContain("canonical-bearer-value");
    expect(JSON.stringify(pending.toolTrace)).not.toContain("item-74");

    await sandbox.confirmSandboxMutation({ actorId: ids.actor, institutionId: ids.institution, runId: ids.run, idempotencyKey: ids.key });
    expect(sandbox.ports.callTool).toHaveBeenCalledWith(expect.objectContaining({
      input: { ...canonical, idempotencyKey: ids.key },
    }));
  });

  it("rejects a procedural post-mutation answer without a retrieved citation", async () => {
    const sandbox = harness({
      decision: { skillId: ids.skill, procedural: true, answerIntent: "Buat", toolRequest: { name: "create", input: { value: "x" } } },
      confirmationAnswer: { response: "Sudah dibuat tanpa sumber.", citedSourceIds: [] },
    });
    await sandbox.runSandbox(baseInput);
    const result = await sandbox.confirmSandboxMutation({ actorId: ids.actor, institutionId: ids.institution, runId: ids.run, idempotencyKey: ids.key });
    expect(result).toMatchObject({ status: "failed", error: { code: "PROCEDURAL_CITATION_REQUIRED" } });
    expect(result.citations).toEqual([]);
    expect(sandbox.ports.callTool).toHaveBeenCalledTimes(1);
  });

  it("keeps a dispatched mutation timeout unknown and never retries", async () => {
    const sandbox = harness({ decision: { skillId: ids.skill, procedural: false, answerIntent: "Buat", toolRequest: { name: "create", input: {} } }, callStatus: "unknown" });
    await sandbox.runSandbox(baseInput);
    const result = await sandbox.confirmSandboxMutation({ actorId: ids.actor, institutionId: ids.institution, runId: ids.run, idempotencyKey: ids.key });
    expect(result.status).toBe("unknown");
    expect(sandbox.ports.callTool).toHaveBeenCalledTimes(1);
  });

  it("records the locked Gemma identity in answer prompts and audit metadata", async () => {
    const sandbox = harness();

    await sandbox.runSandbox(baseInput);

    const generate = vi.mocked(sandbox.ports.generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].prompt).toContain(
      "Locked model identity: gemma4:31b.",
    );
    expect(generate.mock.calls[1][0].prompt).not.toContain("qwen3:14b");
    expect(sandbox.ports.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemma4:31b" }),
    );
  });
});
