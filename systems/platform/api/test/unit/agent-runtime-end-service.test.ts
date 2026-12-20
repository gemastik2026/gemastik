import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config/configuration";
import { AgentRuntimeService } from "../../src/conversations/agent/agent-runtime.service";
import { ensureAgentsSdkBootstrap } from "../../src/conversations/agent/sdk-bootstrap";
import type {
  ActiveService,
  ServicePlanItem,
} from "../../src/conversations/agent/service-registry.service";
import type { SkillCatalogEntry } from "../../src/conversations/agent/skill-runtime";

const conversationId = "00000000-0000-4000-8000-000000000001";
const skillId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000021";
const connectionId = "00000000-0000-4000-8000-000000000031";
const agentId = "00000000-0000-4000-8000-000000000041";
const turnId = "00000000-0000-4000-8000-000000000051";

const config = {
  GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32).toString("base64"),
  OLLAMA_BASE_URL: "http://127.0.0.1:21434",
  OLLAMA_MODEL: "test-model",
  OLLAMA_CONTEXT_LENGTH: 32_768,
  KNOWLEDGE_MAX_ROUNDS: 1,
  KNOWLEDGE_MAX_CALLS: 1,
  KNOWLEDGE_DEADLINE_MS: 5_000,
  GOV_AGENT_MAX_TOOL_STEPS: 4,
} as AppConfig;

const activeService: ActiveService = {
  skillId,
  revisionId,
  connectionId,
  name: "Permohonan Informasi",
  institution: "PPID",
  revision: 1,
  digest: "digest-1",
  activationVersion: 1,
};

const catalog: SkillCatalogEntry[] = [
  {
    skillId,
    revisionId,
    name: activeService.name,
    description: "Layanan uji",
    instructions: "Layani permohonan informasi.",
    resources: [],
    origin: "mcp",
    connectionId,
    connectionName: "PPID",
    uri: "skill://ppid/permohonan-informasi/SKILL.md",
    digest: "digest-1",
    revision: 1,
    institutionName: activeService.institution,
    publicFacts: {},
    tools: [],
  },
];

const plan: ServicePlanItem[] = [
  {
    skillId,
    position: 0,
    serviceName: activeService.name,
    institution: activeService.institution,
    status: "active",
    draftOperationId: null,
    evidenceOperationId: null,
  },
];

type EndServiceTool = {
  name: string;
  invoke: (runContext: never, input: string) => Promise<string>;
};

type BuildAgentResult = {
  agent: { tools: EndServiceTool[] };
};

type RuntimeInternals = {
  initialControl: () => {
    knowledgeResults: unknown[];
    knowledgeBudget: {
      roundsRemaining: number;
      spaces: Set<string>;
      callsRemaining: number;
      deadline: number;
      cache: Map<string, unknown>;
    };
    knowledgeCalls: number;
    streamedChars: number;
    handoff: { reason: string } | null;
    operationId: string | null;
    pendingPrompt: unknown;
    publicState: string | null;
    mutationResult: { status: "submitted" | "unknown"; ticketNumber?: string | undefined } | null;
    serviceEnded: boolean;
    serviceFailure: unknown;
    serviceFailurePreviousName: string | null;
  };
  buildAgent: (input: Record<string, unknown>) => BuildAgentResult;
  compileInstructions: (input: Record<string, unknown>) => string;
};

describe("agent runtime end_service", () => {
  beforeAll(() => {
    ensureAgentsSdkBootstrap(config);
  });

  function setup() {
    const services = {
      end: vi.fn(),
      setPlanStatus: vi.fn(),
      loadState: vi.fn(),
    };
    const runtime = new AgentRuntimeService(
      { query: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      services as never,
      {} as never,
      { getOrThrow: () => config } as never,
    );
    const internals = runtime as unknown as RuntimeInternals;
    const control = internals.initialControl();
    const events: Array<Record<string, unknown>> = [];
    const sink = {
      emit: (event: Record<string, unknown>) => events.push(event),
      flush: vi.fn(() => Promise.resolve(undefined)),
    };
    const built = internals.buildAgent({
      agent: {
        id: agentId,
        institution_id: null,
        name: "Gov-Agent",
        instructions: "Instruksi agen.",
        fallback_message: "Fallback.",
      },
      catalog,
      connections: [],
      spaces: [],
      conversationId,
      bindingHash: "a".repeat(64),
      agentId,
      institutionId: null,
      activeService,
      activationVersion: activeService.activationVersion,
      plan,
      correlationId: "correlation-1",
      signal: new AbortController().signal,
      control,
      sink,
      gate: {},
      availableAttachments: [],
      turnId,
      form: null,
    });
    const endTool = built.agent.tools.find((tool) => tool.name === "end_service");
    if (!endTool) throw new Error("end_service tool was not registered");
    return { services, control, events, sink, endTool, internals };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("closes the session, clears the pending card, and updates the plan after persistence", async () => {
    const { services, control, events, endTool } = setup();
    const pending = { kind: "service_offer", offerId: "offer-1" };
    control.pendingPrompt = pending;
    services.end.mockResolvedValue(2);
    services.setPlanStatus.mockResolvedValue(undefined);

    const result = await endTool.invoke({} as never, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.end).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).toHaveBeenCalledWith({
      conversationId,
      skillId,
      status: "completed",
    });
    expect(control.serviceEnded).toBe(true);
    expect(control.pendingPrompt).toBeNull();
    expect(control.publicState).toBe("active");
    expect(events).toContainEqual({ version: 1, type: "state", state: "active" });
    expect(result).toContain("Permohonan Informasi");
    expect(result).toContain("PPID");
    expect(result).toContain("sudah diakhiri");
    expect(result).not.toContain("belum berhasil");

    const repeated = await endTool.invoke({} as never, "{}");
    expect(repeated).toContain("sudah diakhiri");
    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.setPlanStatus).toHaveBeenCalledTimes(1);
  });

  it("keeps the active service and pending card when services.end() fails and the session stays active", async () => {
    const { services, control, events, endTool } = setup();
    const pending = { kind: "service_offer", offerId: "offer-1" };
    control.pendingPrompt = pending;
    services.end.mockRejectedValue(new Error("database timeout"));
    services.loadState.mockResolvedValue({
      active: activeService,
      pendingOffer: null,
      activationVersion: activeService.activationVersion,
    });

    const result = await endTool.invoke({} as never, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.loadState).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).not.toHaveBeenCalled();
    expect(control.serviceEnded).toBe(false);
    expect(control.pendingPrompt).toBe(pending);
    expect(result).toContain("belum berhasil");
    expect(result).toContain("masih aktif");
    expect(result).toContain("mencoba lagi");
    expect(events).toContainEqual({
      version: 1,
      type: "tool_status",
      tool: "end_service",
      status: "failed",
    });
    expect(events).not.toContainEqual({ version: 1, type: "state", state: "active" });
  });

  it("re-reads the session and treats an uncertain failure as closed when the session is actually empty", async () => {
    const { services, control, endTool } = setup();
    control.pendingPrompt = { kind: "service_offer", offerId: "offer-1" };
    services.end.mockRejectedValue(new Error("response lost"));
    services.loadState.mockResolvedValue({
      active: null,
      pendingOffer: null,
      activationVersion: activeService.activationVersion + 1,
    });
    services.setPlanStatus.mockResolvedValue(undefined);

    const result = await endTool.invoke({} as never, "{}");

    expect(services.loadState).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).toHaveBeenCalledWith({
      conversationId,
      skillId,
      status: "completed",
    });
    expect(control.serviceEnded).toBe(true);
    expect(control.pendingPrompt).toBeNull();
    expect(result).toContain("sudah diakhiri");
  });

  it("still reports a successful close when setPlanStatus() fails after the session closed", async () => {
    const { services, control, events, endTool } = setup();
    control.pendingPrompt = { kind: "service_offer", offerId: "offer-1" };
    services.end.mockResolvedValue(2);
    services.setPlanStatus.mockRejectedValue(new Error("plan table unavailable"));

    const result = await endTool.invoke({} as never, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.setPlanStatus).toHaveBeenCalledTimes(1);
    expect(control.serviceEnded).toBe(true);
    expect(control.pendingPrompt).toBeNull();
    expect(control.publicState).toBe("active");
    expect(events).toContainEqual({ version: 1, type: "state", state: "active" });
    expect(result).toContain("sudah diakhiri");
    expect(result).toContain("penutupan sesi tersimpan");
    expect(result).toContain("rencana layanan gagal");
    expect(result).not.toContain("belum berhasil");
  });

  it("instructs the model to call end_service only for clear requests and preserve active services for questions or prohibitions", () => {
    const { internals } = setup();
    const instructions = internals.compileInstructions({
      agent: {
        instructions: "Instruksi agen.",
        fallback_message: "Fallback.",
      },
      catalog,
      tools: [],
      activeService,
      plan,
      form: null,
    });

    expect(instructions).toContain("Panggil end_service hanya setelah warga secara jelas meminta");
    expect(instructions).toContain("Jika maksud warga ambigu");
    expect(instructions).toContain("Bagaimana cara mengakhiri layanan?");
    expect(instructions).toContain("Jangan akhiri dulu");
    expect(instructions).toContain("tidak ada layanan aktif");
  });
});
