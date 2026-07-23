import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPpidServer } from "../../../mcp-runtime/tests/fixtures/reference-ppid/server";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { SandboxPorts } from "@/lib/sandbox/orchestrator";

const requested = process.env.RUN_SANDBOX_CONTRACT === "true";
const hostedReady = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SECRET_KEY && process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true");
const contract = requested ? describe : describe.skip;
const suffix = crypto.randomUUID();
const ids = {
  source: crypto.randomUUID(),
  skill: crypto.randomUUID(),
  scenario: crypto.randomUUID(),
};
const evidence = "Permohonan informasi PPID diajukan dengan identitas, rincian informasi, dan tujuan penggunaan informasi.";
const created = { userId: "", institutionId: "", agentId: "", toolIds: new Map<string, string>() };
let admin: ReturnType<typeof createClient<Database>>;
let sandbox: ReturnType<(typeof import("@/lib/sandbox/orchestrator"))["createSandboxOrchestrator"]>;
let productionPorts: SandboxPorts;
let callCount = 0;
let adapter: ReturnType<typeof createPpidServer> | undefined;
let adapterDirectory = "";

function must(error: { message: string } | null, context: string) {
  if (error) throw new Error(`${context}: ${error.message}`);
}

function strictSchema(value: unknown): Json {
  if (Array.isArray(value)) return value.map(strictSchema);
  if (!value || typeof value !== "object") return value as Json;
  const result: Record<string, Json> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "format" && entry === "uuid") {
      result.pattern = "^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";
    } else {
      result[key] = strictSchema(entry);
    }
  }
  return result;
}

contract("grounded sandbox contract", () => {
  beforeAll(async () => {
    if (!hostedReady) throw new Error("SANDBOX_CONTRACT_HOSTED_CREDENTIALS_UNAVAILABLE");
    vi.stubEnv("NODE_ENV", "development");
    const [{ createLlamaIndexModels }, orchestrator, production] = await Promise.all([
      import("@/lib/llamaindex/model"),
      import("@/lib/sandbox/orchestrator"),
      import("@/lib/sandbox/production"),
    ]);
    productionPorts = production.productionSandboxPorts;
    admin = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

    const email = `sandbox-${suffix}@example.invalid`;
    const { data: user, error: userError } = await admin.auth.admin.createUser({ email, password: "Contract-only-development-42!", email_confirm: true });
    must(userError, "create user");
    if (!user.user) throw new Error("create user returned no user");
    created.userId = user.user.id;
    must((await admin.from("profiles").upsert({ id: created.userId, email })).error, "upsert profile");
    const { data: institution, error: institutionError } = await admin.from("institutions").insert({ name: `Sandbox ${suffix}`, slug: `sandbox-${suffix}`, created_by: created.userId }).select("id").single();
    must(institutionError, "create institution");
    created.institutionId = institution!.id;
    must((await admin.from("institution_members").insert({ institution_id: created.institutionId, user_id: created.userId, role: "institution_admin", status: "active" })).error, "create membership");
    const { data: agent, error: agentError } = await admin.from("agents").insert({
      institution_id: created.institutionId,
      name: `PPID Sandbox ${suffix}`,
      description: "Asisten pengujian PPID.",
      instructions: "Jawab hanya dengan bukti resmi.",
      fallback_message: "Informasi belum tersedia dari sumber resmi.",
      created_by: created.userId,
      updated_by: created.userId,
    }).select("id").single();
    must(agentError, "create agent");
    created.agentId = agent!.id;
    must((await admin.from("skills").insert({ id: ids.skill, institution_id: created.institutionId, agent_id: created.agentId, name: "Layanan PPID", description: "Prosedur dan validasi PPID", instructions: "Gunakan evidence dan tool yang dipetakan.", is_active: true, sort_order: 1 })).error, "create skill");

    const { embedModel } = createLlamaIndexModels();
    const embedding = await embedModel.getTextEmbedding(evidence);
    must((await admin.from("knowledge_sources").insert({ id: ids.source, institution_id: created.institutionId, kind: "text", title: "SOP Permohonan PPID", content_text: evidence, status: "ready", created_by: created.userId })).error, "create source");
    const { data: revision, error: revisionError } = await admin.from("knowledge_source_revisions").insert({ institution_id: created.institutionId, source_id: ids.source, revision_number: 1, status: "ready", chunk_count: 1, content_checksum: suffix.replaceAll("-", "") }).select("id").single();
    must(revisionError, "create revision");
    must((await admin.from("knowledge_chunks").insert({ institution_id: created.institutionId, source_id: ids.source, revision_id: revision!.id, chunk_index: 0, content: evidence, checksum: suffix.replaceAll("-", ""), embedding: `[${embedding!.join(",")}]`, location: { section: "Permohonan" } })).error, "create chunk");
    must((await admin.from("knowledge_sources").update({ active_revision_id: revision!.id }).eq("id", ids.source)).error, "activate revision");
    must((await admin.from("agent_knowledge_scopes").insert({ institution_id: created.institutionId, agent_id: created.agentId, skill_id: ids.skill, source_id: ids.source, is_required: true })).error, "map knowledge");

    adapterDirectory = await mkdtemp(path.join(tmpdir(), "sandbox-contract-ppid-"));
    adapter = createPpidServer({ dataFile: path.join(adapterDirectory, "applications.json") });
    const adapterServer = await adapter.listen(0);
    const endpoint = `http://127.0.0.1:${(adapterServer.address() as AddressInfo).port}/mcp`;
    const connectionId = crypto.randomUUID();
    must((await admin.from("mcp_connections").insert({ id: connectionId, institution_id: created.institutionId, name: `PPID ${suffix}`, endpoint, reference_adapter: true, auth_type: "none", status: "healthy", discovery_revision: 1, created_by: created.userId })).error, "create MCP connection");
    const discoveryClient = new Client({ name: "sandbox-contract", version: "1.0.0" });
    const discoveryTransport = new StreamableHTTPClientTransport(new URL(endpoint));
    await discoveryClient.connect(discoveryTransport);
    const listed = await discoveryClient.listTools();
    await discoveryClient.close();
    const discovered = listed.tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", inputSchema: strictSchema(tool.inputSchema), capabilityMetadata: {} }));
    expect(discovered.map((tool) => tool.name).sort()).toEqual(["create_test_application", "get_test_application_status", "validate_application_draft"]);
    for (const tool of discovered) {
      const toolId = crypto.randomUUID();
      created.toolIds.set(tool.name, toolId);
      must((await admin.from("mcp_tools").insert({ id: toolId, institution_id: created.institutionId, connection_id: connectionId, name: tool.name, description: tool.description, input_schema: tool.inputSchema as Json, capability_metadata: tool.capabilityMetadata as Json, discovery_revision: 1, is_active: true })).error, `create tool ${tool.name}`);
      must((await admin.from("skill_mcp_tools").insert({ institution_id: created.institutionId, skill_id: ids.skill, tool_id: toolId, is_mutation: tool.name === "create_test_application", requires_confirmation: tool.name === "create_test_application" })).error, `map tool ${tool.name}`);
    }
    must((await admin.from("agent_test_scenarios").insert({ id: ids.scenario, institution_id: created.institutionId, agent_id: created.agentId, name: "Prosedur PPID", input: "[PROCEDURAL] Bagaimana mengajukan permohonan?", assertions: { citationRequired: true, expectedSkillId: ids.skill, allowedToolIds: [...created.toolIds.values()], deniedToolIds: [], expectedStatus: "passed" }, is_required: true })).error, "create scenario");

    const ports: SandboxPorts = {
      ...productionPorts,
      async generate(request) {
        if (request.prompt.startsWith("CLASSIFICATION_BOUNDARY")) {
          if (request.prompt.includes("[UNMAPPED]")) return JSON.stringify({ skillId: ids.skill, procedural: false, answerIntent: "Jawab", toolRequest: { name: "unmapped_external_tool", input: {} } });
          if (request.prompt.includes("[VALIDATE]")) return JSON.stringify({ skillId: ids.skill, procedural: false, answerIntent: "Validasi draf", toolRequest: { name: "validate_application_draft", input: { applicantName: "Rina", email: "rina@example.test", informationRequested: "Data anggaran", purpose: "Pengawasan publik" } } });
          if (request.prompt.includes("[MUTATION]")) return JSON.stringify({ skillId: ids.skill, procedural: false, answerIntent: "Buat permohonan", toolRequest: { name: "create_test_application", input: { applicantName: "Rina", email: "rina@example.test", informationRequested: "Data anggaran", purpose: "Pengawasan publik" } } });
          return JSON.stringify({ skillId: ids.skill, procedural: true, answerIntent: evidence, toolRequest: null });
        }
        return productionPorts.generate(request);
      },
      async callTool(input) {
        callCount += 1;
        return productionPorts.callTool(input);
      },
    };
    sandbox = orchestrator.createSandboxOrchestrator(ports);
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (hostedReady && admin && created.institutionId) {
      await admin.from("audit_events").delete().eq("institution_id", created.institutionId);
      await admin.from("institutions").delete().eq("id", created.institutionId);
    }
    if (hostedReady && admin && created.userId) await admin.auth.admin.deleteUser(created.userId);
    await adapter?.close();
    if (adapterDirectory) await rm(adapterDirectory, { recursive: true, force: true });
  });

  it("grounds procedural output, denies unmapped tools before network, and calls mapped validation", async () => {
    const common = { actorId: created.userId, institutionId: created.institutionId, agentId: created.agentId, target: "draft" as const };
    const grounded = await sandbox.runSandbox({ ...common, scenarioId: ids.scenario, input: "[PROCEDURAL] Bagaimana mengajukan permohonan?" });
    expect(grounded.status, JSON.stringify({ error: grounded.error, retrievalTrace: grounded.retrievalTrace, toolTrace: grounded.toolTrace })).toBe("completed");
    expect(grounded.citations).toEqual([expect.objectContaining({ sourceId: ids.source })]);

    const before = callCount;
    const denied = await sandbox.runSandbox({ ...common, input: "[UNMAPPED] gunakan tool eksternal" });
    expect(denied.toolTrace[0]).toMatchObject({ decision: "denied", reason: "TOOL_NOT_MAPPED" });
    expect(callCount).toBe(before);

    const validated = await sandbox.runSandbox({ ...common, input: "[VALIDATE] validasi draf" });
    expect(validated.status, JSON.stringify({ error: validated.error, retrievalTrace: validated.retrievalTrace, toolTrace: validated.toolTrace })).toBe("completed");
    expect(validated.toolTrace[0]).toMatchObject({ decision: "called", status: "success" });
    expect(JSON.stringify([grounded, denied, validated])).not.toMatch(/bearer\s|authorization|eyJ[A-Za-z0-9_-]+\./i);
  }, 120_000);

  it("pauses a mapped mutation, confirms once idempotently, and keeps timeout uncertainty terminal", async () => {
    const common = { actorId: created.userId, institutionId: created.institutionId, agentId: created.agentId, target: "draft" as const };
    const pending = await sandbox.runSandbox({ ...common, input: "[MUTATION] buat permohonan" });
    expect(pending.status, JSON.stringify({ error: pending.error, retrievalTrace: pending.retrievalTrace, toolTrace: pending.toolTrace })).toBe("confirmation_required");
    const before = callCount;
    const key = crypto.randomUUID();
    const completed = await sandbox.confirmSandboxMutation({ actorId: created.userId, institutionId: created.institutionId, runId: pending.runId, idempotencyKey: key });
    const repeated = await sandbox.confirmSandboxMutation({ actorId: created.userId, institutionId: created.institutionId, runId: pending.runId, idempotencyKey: key });
    expect(completed.status).toBe("completed");
    expect(repeated).toEqual(completed);
    expect(callCount).toBe(before + 1);

    const timeoutSandbox = (await import("@/lib/sandbox/orchestrator")).createSandboxOrchestrator({
      ...productionPorts,
      generate: async (request) => request.prompt.startsWith("CLASSIFICATION_BOUNDARY")
        ? JSON.stringify({ skillId: ids.skill, procedural: false, answerIntent: "Buat permohonan", toolRequest: { name: "create_test_application", input: { applicantName: "Rina", email: "rina@example.test", informationRequested: "Data anggaran", purpose: "Pengawasan publik" } } })
        : productionPorts.generate(request),
      callTool: async () => ({ status: "unknown", retryable: false, verificationHint: "Verify externally." }),
    });
    const timeoutPending = await timeoutSandbox.runSandbox({ ...common, input: "[MUTATION] timeout" });
    const unknown = await timeoutSandbox.confirmSandboxMutation({ actorId: created.userId, institutionId: created.institutionId, runId: timeoutPending.runId, idempotencyKey: crypto.randomUUID() });
    const terminal = await timeoutSandbox.confirmSandboxMutation({ actorId: created.userId, institutionId: created.institutionId, runId: timeoutPending.runId, idempotencyKey: crypto.randomUUID() });
    expect(unknown.status).toBe("unknown");
    expect(terminal).toEqual(unknown);
    expect(JSON.stringify([pending, completed, unknown])).not.toMatch(/bearer\s|authorization|eyJ[A-Za-z0-9_-]+\./i);
  }, 120_000);

  it("runs a snapshot-only active-version scenario without a live scenario FK", async () => {
    const versionId = crypto.randomUUID();
    const snapshotScenarioId = crypto.randomUUID();
    const snapshot = {
      schemaVersion: 1,
      model: "qwen3:14b",
      embeddingModel: "nomic-embed-text",
      id: created.agentId,
      name: `PPID Sandbox ${suffix}`,
      description: "Asisten pengujian PPID.",
      instructions: "Jawab hanya dengan bukti resmi.",
      fallbackMessage: "Informasi belum tersedia dari sumber resmi.",
      skills: [{
        id: ids.skill,
        name: "Layanan PPID",
        description: "Prosedur dan validasi PPID",
        instructions: "Gunakan evidence yang dipetakan.",
        active: true,
        sortOrder: 1,
        fields: [],
        knowledge: [{ sourceId: ids.source, required: true }],
        tools: [],
      }],
      agentKnowledge: [],
      scenarios: [{
        id: snapshotScenarioId,
        name: "Snapshot only",
        input: "[PROCEDURAL] Bagaimana mengajukan permohonan?",
        required: true,
        assertions: {
          citationRequired: true,
          expectedSkillId: ids.skill,
          allowedToolIds: [],
          deniedToolIds: [],
          expectedStatus: "passed",
        },
      }],
    };
    must((await admin.from("agent_versions").insert({
      id: versionId,
      institution_id: created.institutionId,
      agent_id: created.agentId,
      version_number: 1,
      snapshot: snapshot as Json,
      published_by: created.userId,
    })).error, "create active snapshot");
    must((await admin.from("agents").update({ active_version_id: versionId, status: "published" }).eq("id", created.agentId)).error, "activate snapshot");
    must((await admin.from("agent_test_scenarios").delete().eq("id", ids.scenario)).error, "delete live draft scenario");

    const result = await sandbox.runSandbox({
      actorId: created.userId,
      institutionId: created.institutionId,
      agentId: created.agentId,
      target: "active_version",
      versionId,
      scenarioId: snapshotScenarioId,
      input: "[PROCEDURAL] Bagaimana mengajukan permohonan?",
    });
    expect(result).toMatchObject({ status: "completed", assertions: { passed: true } });
    const { data: stored, error } = await admin.from("sandbox_runs").select("scenario_id,assertions,version_id").eq("id", result.runId).single();
    must(error, "load active snapshot run");
    expect(stored).toMatchObject({ scenario_id: null, version_id: versionId });
    expect(stored!.assertions).toMatchObject({ selectedScenarioId: snapshotScenarioId });
  }, 120_000);
});
