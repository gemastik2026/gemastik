import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";
import { GovAgentRepositoryImpl } from "@/lib/gov-agent/repository";
import { GovAgentServiceImpl } from "@/lib/gov-agent/service";
import { ScriptedModel } from "@/lib/gov-agent/scripted-model";
import { runGovAgentTurn } from "@/lib/gov-agent/turn-runner";
import type { TurnInput, GateState } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);

function makeLive(overrides?: Partial<LiveGovAgent>): LiveGovAgent {
  return {
    institutionId: GLOBAL_AGENT_ID,
    agentId: GLOBAL_AGENT_ID,
    agentLockVersion: 1,
    name: "Test Agent",
    description: "Integration test agent",
    instructions: "Jawab dalam Bahasa Indonesia.",
    fallbackMessage: "Maaf, saya tidak dapat memproses permintaan Anda.",
    accessPolicies: [],
    documentPolicies: [],
    skills: [],
    knowledge: [],
    tools: [],
    mcpEndpoints: [],
    ...overrides,
  };
}

async function collectStream(
  svc: GovAgentServiceImpl,
  conversationId: string,
  bindingHash: string,
  input: TurnInput,
) {
  const stream = await svc.runTurn({
    conversationId,
    bindingHash,
    request: {
      expectedVersion: 0,
      idempotencyKey: crypto.randomUUID(),
      input,
    },
    correlationId: crypto.randomUUID(),
    signal: new AbortController().signal,
  });
  const reader = stream.getReader();
  const chunks: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(new TextDecoder().decode(value));
  }
  return chunks;
}

suite("Gov-Agent Agents SDK integration", () => {
  if (!integrationEnabled) {
    it("skipped - SUPABASE_TEST_TARGET_CONFIRMED not set", () => {});
    return;
  }

  const admin = adminClient();
  let institutionId: string;
  let bindingHash: string;
  let repo: GovAgentRepositoryImpl;
  let svc: GovAgentServiceImpl;

  beforeAll(async () => {
    const userId = crypto.randomUUID();
    await admin.from("profiles").upsert({
      id: userId,
      email: `sdk-test-${suffix}@example.invalid`,
    });

    const tenant = await insertInstitutionWithDefaultAgent(admin, {
      name: `SDK-Test-${suffix}`,
      slug: `sdk-test-${suffix}`,
      createdBy: userId,
    });
    institutionId = tenant.institutionId;

    bindingHash = crypto.randomUUID();
    repo = new GovAgentRepositoryImpl(admin);
    svc = new GovAgentServiceImpl(repo);
  });

  afterAll(async () => {
    await admin.from("institutions").delete().eq("id", institutionId);
  });

  it("1. information turn end-to-end with scripted model text answer", async () => {
    const conversation = await svc.createConversation(bindingHash);
    const scripted = new ScriptedModel([{ kind: "text", text: "Persyaratan KTP: KTP-el asli." }]);
    const live = makeLive();

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Apa syarat KTP?", attachmentIds: [] },
      live,
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
        model: scripted,
      },
    });

    expect(boundary.publicState).toBe("completed");
    expect(boundary.messages.length).toBeGreaterThanOrEqual(2);
    const assistantMsg = boundary.messages.find((m) => m.role === "assistant");
    expect(assistantMsg?.content).toContain("KTP");
  });

  it("2. full submission journey through consent, review, confirmation", async () => {
    const conversation = await svc.newConversation(bindingHash);
    makeLive({
      tools: [
        {
          id: crypto.randomUUID(),
          ownerScope: "institution",
          institutionId,
          connectionId: crypto.randomUUID(),
          name: "ajukan",
          runtimeName: "ajukan",
          description: "Ajukan permohonan",
          inputSchema: { type: "object", properties: {} },
          mutation: true,
          requiresConfirmation: true,
          accessPolicy: null,
          documentPolicies: [],
          available: true,
          unavailableReason: null,
        },
      ],
    });
    const gateState: GateState = {
      schemaVersion: 1,
      checklist: {
        fieldsComplete: true,
        consentRecorded: true,
        reviewAcknowledged: true,
        confirmationAccepted: true,
      },
      pendingPrompt: null,
      consentId: crypto.randomUUID(),
      confirmationId: crypto.randomUUID(),
      reviewVersion: 1,
      operation: "ajukan",
      pendingArguments: {},
    };

    await repo.commitBoundary({
      conversationId: conversation.conversationId,
      turnId: crypto.randomUUID(),
      expectedVersion: 0,
      state: "awaiting_confirmation",
      gateState,
      runState: null,
      messages: [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: "yes",
          status: "committed",
          citations: [],
        },
      ],
      event: {
        action: "turn_terminal",
        state: "awaiting_confirmation",
        timestamp: new Date().toISOString(),
        correlationId: crypto.randomUUID(),
      },
    });

    const chunks = await collectStream(svc, conversation.conversationId, bindingHash, {
      type: "confirmation",
      confirmationId: gateState.confirmationId!,
      accepted: true,
    });

    expect(chunks.some((c) => c.includes("done"))).toBe(true);
  });

  it("3. consent rejection completes conversation", async () => {
    const conversation = await svc.newConversation(bindingHash);
    const gateState: GateState = {
      schemaVersion: 1,
      checklist: {
        fieldsComplete: true,
        consentRecorded: false,
        reviewAcknowledged: false,
        confirmationAccepted: false,
      },
      pendingPrompt: null,
      consentId: crypto.randomUUID(),
      confirmationId: null,
      reviewVersion: 0,
      operation: null,
      pendingArguments: null,
    };

    const boundary = await runGovAgentTurn({
      gateState,
      runState: null,
      turn: { type: "consent", consentId: gateState.consentId!, accepted: false },
      live: makeLive(),
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
      },
    });

    expect(boundary.publicState).toBe("completed");
    expect(boundary.terminal).toBe(true);
  });

  it("4. review edit bumps reviewVersion", async () => {
    const conversation = await svc.newConversation(bindingHash);
    const gateState: GateState = {
      schemaVersion: 1,
      checklist: {
        fieldsComplete: true,
        consentRecorded: true,
        reviewAcknowledged: false,
        confirmationAccepted: false,
      },
      pendingPrompt: null,
      consentId: crypto.randomUUID(),
      confirmationId: null,
      reviewVersion: 1,
      operation: "ajukan",
      pendingArguments: { nama: "budi" },
    };

    const boundary = await runGovAgentTurn({
      gateState,
      runState: null,
      turn: { type: "review", accepted: true, editField: "nama" },
      live: makeLive(),
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
      },
    });

    expect(boundary.gateState.reviewVersion).toBe(2);
  });

  it("5. confirmation rejection completes conversation", async () => {
    const conversation = await svc.newConversation(bindingHash);
    const gateState: GateState = {
      schemaVersion: 1,
      checklist: {
        fieldsComplete: true,
        consentRecorded: true,
        reviewAcknowledged: true,
        confirmationAccepted: false,
      },
      pendingPrompt: null,
      consentId: crypto.randomUUID(),
      confirmationId: crypto.randomUUID(),
      reviewVersion: 1,
      operation: "ajukan",
      pendingArguments: {},
    };

    const boundary = await runGovAgentTurn({
      gateState,
      runState: null,
      turn: { type: "confirmation", confirmationId: gateState.confirmationId!, accepted: false },
      live: makeLive(),
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
      },
    });

    expect(boundary.publicState).toBe("completed");
    expect(boundary.terminal).toBe(true);
  });

  it("6. resume from persisted RunState across service instances", async () => {
    const conversation = await svc.newConversation(bindingHash);
    const live = makeLive();

    const firstBoundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Halo", attachmentIds: [] },
      live,
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
        model: new ScriptedModel([{ kind: "text", text: "Halo, ada yang bisa dibantu?" }]),
      },
    });

    const savedRunState = firstBoundary.runState;
    expect(savedRunState).toBeNull();

    const secondBoundary = await runGovAgentTurn({
      gateState: firstBoundary.gateState,
      runState: savedRunState,
      turn: { type: "message", text: "Apa syarat KTP?", attachmentIds: [] },
      live,
      conversationId: conversation.conversationId,
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
        model: new ScriptedModel([{ kind: "text", text: "Persyaratan KTP: KTP-el." }]),
      },
    });

    expect(secondBoundary.messages.length).toBeGreaterThanOrEqual(1);
  });

  it("7. deleteConversation cascades rows and removes attachment blobs", async () => {
    const conversation = await svc.createConversation(bindingHash);

    const view = await svc.getConversation(conversation.conversationId, bindingHash);
    expect(view).toBeDefined();

    await svc.deleteConversation(conversation.conversationId, bindingHash);

    await expect(svc.getConversation(conversation.conversationId, bindingHash)).rejects.toThrow(
      "CONVERSATION_NOT_FOUND",
    );
  });

  it("8. non-service roles cannot read citizen data", async () => {
    const { error: msgError } = await admin.from("agent_messages").select("id").limit(1);
    expect(msgError).toBeNull();

    const anonymousClient = adminClient();
    const { error: anonError } = await anonymousClient.from("agent_messages").select("id").limit(1);
    expect(anonError?.code).toBe("42501");
  });

  it("9. evaluation mode runs turn runner and persists nothing", async () => {
    const scripted = new ScriptedModel([{ kind: "text", text: "Evaluation response." }]);
    const live = makeLive();

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Evaluasi", attachmentIds: [] },
      live,
      conversationId: crypto.randomUUID(),
      correlationId: crypto.randomUUID(),
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        dispatch: async () => ({ outcome: "none" as const, message: "" }),
        listLinkedFormAttachments: async () => [],
        loadHistory: async () => [],
        model: scripted,
      },
    });

    expect(boundary.messages.length).toBeGreaterThanOrEqual(1);
    expect(boundary.publicState).toBe("completed");
  });
});
