import { describe, expect, it, vi } from "vitest";
import { evaluatePublishChecks } from "@/lib/publication/checks";
import { createPublicationService } from "@/lib/publication/service";
import type { PublishCheckContext } from "@/lib/publication/types";

const ids = {
  agent: "00000000-0000-4000-8000-000000000001",
  institution: "00000000-0000-4000-8000-000000000002",
  skill: "00000000-0000-4000-8000-000000000003",
  field: "00000000-0000-4000-8000-000000000004",
  source: "00000000-0000-4000-8000-000000000005",
  revision: "00000000-0000-4000-8000-000000000006",
  tool: "00000000-0000-4000-8000-000000000007",
  connection: "00000000-0000-4000-8000-000000000008",
  scenario: "00000000-0000-4000-8000-000000000009",
  run: "00000000-0000-4000-8000-000000000010",
};

function validContext(): PublishCheckContext {
  return {
    agent: {
      id: ids.agent,
      institutionId: ids.institution,
      name: "Agent PPID",
      description: "Melayani permohonan informasi publik.",
      instructions: "Jawab hanya berdasarkan sumber resmi.",
      fallbackMessage: "Informasi belum tersedia.",
      lockVersion: 3,
      updatedAt: "2026-07-19T10:00:00.000Z",
      skills: [{
        id: ids.skill,
        name: "Permohonan informasi",
        description: "Mencatat permohonan.",
        instructions: "Minta data yang diperlukan.",
        active: true,
        sortOrder: 1,
        packageRevisionId: "00000000-0000-4000-8000-000000000101",
        fields: [{
          id: ids.field,
          fieldKey: "email",
          label: "Alamat email",
          fieldType: "email",
          required: true,
          sortOrder: 1,
          validation: { minLength: 3, maxLength: 120, pattern: "^.+@.+$" },
        }],
        knowledge: [{ sourceId: ids.source, required: true }],
        tools: [{ toolId: ids.tool, required: true, mutation: false, requiresConfirmation: false }],
      }],
      agentKnowledge: [],
      scenarios: [{
        id: ids.scenario,
        name: "Jawaban bersumber",
        input: "Bagaimana mengajukan permohonan?",
        required: true,
        sortOrder: 1,
        assertions: {
          citationRequired: true,
          allowedToolIds: [ids.tool],
          deniedToolIds: [],
          expectedStatus: "passed",
        },
      }],
    },
    knowledgeSources: [{
      id: ids.source,
      active: true,
      status: "ready",
      activeRevisionId: ids.revision,
    }],
    tools: [{
      id: ids.tool,
      connectionId: ids.connection,
      active: true,
      discoveryRevision: 2,
    }],
    connections: [{ id: ids.connection, status: "healthy", discoveryRevision: 2 }],
    scenarioRuns: [{
      scenarioId: ids.scenario,
      lastRunId: ids.run,
      runId: ids.run,
      status: "passed",
      target: "draft",
      createdAt: "2026-07-19T10:01:00.000Z",
    }],
    documentPolicyMappings: [],
  };
}

function failedCodes(context: PublishCheckContext) {
  return evaluatePublishChecks(context).checks.filter((check) => !check.passed).map((check) => check.code);
}

describe("evaluatePublishChecks", () => {
  it("returns every passing check in stable order for a valid draft", () => {
    const result = evaluatePublishChecks(validContext());
    expect(result.canPublish).toBe(true);
    expect(result.checks.map((check) => check.code)).toEqual([
      "IDENTITY_COMPLETE",
      "ACTIVE_SKILL",
      "FIELD_RULES",
      "REQUIRED_KNOWLEDGE_READY",
      "REQUIRED_TOOLS_READY",
      "MCP_HEALTHY",
      "REQUIRED_SCENARIOS_PASSED",
      "DOCUMENT_POLICY_MAPPINGS",
    ]);
    expect(result.checks.every((check) => check.passed)).toBe(true);
  });

  it("blocks incomplete identity and reports all identity object IDs", () => {
    const context = validContext();
    context.agent.description = " ";
    context.agent.instructions = "";
    context.agent.fallbackMessage = "";
    const result = evaluatePublishChecks(context);
    expect(failedCodes(context)).toEqual(["IDENTITY_COMPLETE"]);
    expect(result.checks[0].objectIds).toEqual([ids.agent]);
  });

  it("blocks a draft with zero active skills", () => {
    const context = validContext();
    context.agent.skills[0].active = false;
    expect(failedCodes(context)).toContain("ACTIVE_SKILL");
  });

  it.each([
    ["duplicate keys", (context: PublishCheckContext) => context.agent.skills[0].fields.push({ ...context.agent.skills[0].fields[0], id: crypto.randomUUID() })],
    ["invalid regex", (context: PublishCheckContext) => { context.agent.skills[0].fields[0].validation.pattern = "["; }],
    ["minimum above maximum", (context: PublishCheckContext) => { context.agent.skills[0].fields[0].validation = { minLength: 9, maxLength: 2 }; }],
    ["empty select options", (context: PublishCheckContext) => { context.agent.skills[0].fields[0].fieldType = "select"; context.agent.skills[0].fields[0].validation.options = []; }],
    ["missing required label", (context: PublishCheckContext) => { context.agent.skills[0].fields[0].label = " "; }],
  ])("blocks invalid field rules: %s", (_name, mutate) => {
    const context = validContext();
    mutate(context);
    expect(failedCodes(context)).toContain("FIELD_RULES");
  });

  it.each([
    ["missing", (context: PublishCheckContext) => { context.knowledgeSources = []; }],
    ["inactive", (context: PublishCheckContext) => { context.knowledgeSources[0].active = false; }],
    ["not ready", (context: PublishCheckContext) => { context.knowledgeSources[0].status = "processing"; }],
    ["without active revision", (context: PublishCheckContext) => { context.knowledgeSources[0].activeRevisionId = null; }],
  ])("blocks a required knowledge source that is %s", (_name, mutate) => {
    const context = validContext();
    mutate(context);
    const check = evaluatePublishChecks(context).checks.find((item) => item.code === "REQUIRED_KNOWLEDGE_READY");
    expect(check).toMatchObject({ passed: false, objectIds: [ids.source] });
  });

  it.each([
    ["missing", (context: PublishCheckContext) => { context.tools = []; }],
    ["inactive", (context: PublishCheckContext) => { context.tools[0].active = false; }],
    ["from an old discovery", (context: PublishCheckContext) => { context.tools[0].discoveryRevision = 1; }],
  ])("blocks a required tool that is %s", (_name, mutate) => {
    const context = validContext();
    mutate(context);
    const check = evaluatePublishChecks(context).checks.find((item) => item.code === "REQUIRED_TOOLS_READY");
    expect(check).toMatchObject({ passed: false, objectIds: [ids.tool] });
  });

  it("blocks an unhealthy required tool connection", () => {
    const context = validContext();
    context.connections[0].status = "unhealthy";
    const check = evaluatePublishChecks(context).checks.find((item) => item.code === "MCP_HEALTHY");
    expect(check).toMatchObject({ passed: false, objectIds: [ids.connection] });
  });

  it.each([
    ["absent", (context: PublishCheckContext) => { context.scenarioRuns = []; }],
    ["stale", (context: PublishCheckContext) => { context.scenarioRuns[0].createdAt = "2026-07-19T09:59:59.000Z"; }],
    ["failed", (context: PublishCheckContext) => { context.scenarioRuns[0].status = "failed"; }],
    ["not a draft run", (context: PublishCheckContext) => { context.scenarioRuns[0].target = "active_version"; }],
    ["not the recorded run", (context: PublishCheckContext) => { context.scenarioRuns[0].lastRunId = crypto.randomUUID(); }],
  ])("blocks a required scenario whose latest run is %s", (_name, mutate) => {
    const context = validContext();
    mutate(context);
    const check = evaluatePublishChecks(context).checks.find((item) => item.code === "REQUIRED_SCENARIOS_PASSED");
    expect(check).toMatchObject({ passed: false, objectIds: [ids.scenario] });
  });

  it("returns all independent blockers at once in stable order", () => {
    const context = validContext();
    context.agent.name = "";
    context.agent.skills[0].active = false;
    context.agent.skills[0].fields[0].validation.pattern = "[";
    context.knowledgeSources[0].status = "failed";
    context.tools[0].active = false;
    context.connections[0].status = "unhealthy";
    context.scenarioRuns[0].status = "failed";
    expect(failedCodes(context)).toEqual([
      "IDENTITY_COMPLETE",
      "ACTIVE_SKILL",
      "FIELD_RULES",
      "REQUIRED_KNOWLEDGE_READY",
      "REQUIRED_TOOLS_READY",
      "MCP_HEALTHY",
      "REQUIRED_SCENARIOS_PASSED",
    ]);
  });
});

describe("DOCUMENT_POLICY_MAPPINGS", () => {
  it("passes when no document policy mappings are declared", () => {
    const context = validContext();
    const result = evaluatePublishChecks(context);
    const check = result.checks.find((c) => c.code === "DOCUMENT_POLICY_MAPPINGS");
    expect(check?.passed).toBe(true);
  });

  it("passes when all referenced tool IDs in document policy mappings are active", () => {
    const context = validContext();
    context.documentPolicyMappings = [{ toolId: ids.tool, operation: "register:complaint", valid: true, errors: [] }];
    const result = evaluatePublishChecks(context);
    const check = result.checks.find((c) => c.code === "DOCUMENT_POLICY_MAPPINGS");
    expect(check?.passed).toBe(true);
  });

  it("blocks when a document policy mapping references an inactive tool", () => {
    const context = validContext();
    context.tools[0].active = false;
    context.documentPolicyMappings = [{ toolId: ids.tool, operation: "register:complaint", valid: true, errors: [] }];
    const result = evaluatePublishChecks(context);
    const check = result.checks.find((c) => c.code === "DOCUMENT_POLICY_MAPPINGS");
    expect(check?.passed).toBe(false);
  });

  it("blocks when a document policy mapping has validation errors", () => {
    const context = validContext();
    context.documentPolicyMappings = [{ toolId: ids.tool, operation: "register:complaint", valid: false, errors: ["Invalid MIME type"] }];
    const result = evaluatePublishChecks(context);
    const check = result.checks.find((c) => c.code === "DOCUMENT_POLICY_MAPPINGS");
    expect(check?.passed).toBe(false);
  });
});

describe("publication service", () => {
  it("reloads fresh state, returns every blocker, and never calls publication while blocked", async () => {
    const context = validContext();
    context.agent.name = "";
    context.knowledgeSources[0].status = "failed";
    const publish = vi.fn();
    const loadContext = vi.fn().mockResolvedValue(context);
    const service = createPublicationService({
      loadContext,
      loadVersions: vi.fn().mockResolvedValue([]),
      publish,
      rollback: vi.fn(),
      versionBelongsToAgent: vi.fn(),
    });
    await expect(service.publish({ actorId: crypto.randomUUID(), institutionId: ids.institution, agentId: ids.agent }))
      .rejects.toMatchObject({ code: "PUBLISH_BLOCKED", checks: expect.arrayContaining([
        expect.objectContaining({ code: "IDENTITY_COMPLETE", passed: false }),
        expect.objectContaining({ code: "REQUIRED_KNOWLEDGE_READY", passed: false }),
      ]) });
    expect(loadContext).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("builds the safe Task 6 snapshot and calls the atomic port with the fresh lock version", async () => {
    const context = validContext();
    const publish = vi.fn().mockResolvedValue({ versionId: crypto.randomUUID(), versionNumber: 4 });
    const service = createPublicationService({
      loadContext: vi.fn().mockResolvedValue(context),
      loadVersions: vi.fn().mockResolvedValue([]),
      publish,
      rollback: vi.fn(),
      versionBelongsToAgent: vi.fn(),
    });
    await service.publish({ actorId: crypto.randomUUID(), institutionId: ids.institution, agentId: ids.agent });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      institutionId: ids.institution,
      agentId: ids.agent,
      expectedLockVersion: 3,
      snapshot: expect.objectContaining({ schemaVersion: 5, name: "Agent PPID" }),
    }));
    expect(JSON.stringify(publish.mock.calls[0][0].snapshot)).not.toMatch(/"(?:endpoint|encrypted_credential|credential_iv|credential_tag|content_text|storage_path|embedding)"\s*:/);
  });

  it("validates rollback ownership before calling the atomic port", async () => {
    const rollback = vi.fn();
    const service = createPublicationService({
      loadContext: vi.fn(),
      loadVersions: vi.fn(),
      publish: vi.fn(),
      rollback,
      versionBelongsToAgent: vi.fn().mockResolvedValue(false),
    });
    await expect(service.rollback({ actorId: crypto.randomUUID(), institutionId: ids.institution, agentId: ids.agent, versionId: crypto.randomUUID() }))
      .rejects.toThrow("Versi tidak ditemukan");
    expect(rollback).not.toHaveBeenCalled();
  });
});
