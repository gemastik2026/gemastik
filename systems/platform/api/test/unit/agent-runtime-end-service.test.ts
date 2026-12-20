import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { arrayOf, recordOf } from "../../src/common/value";
import { validateConfig } from "../../src/config/configuration";
import { AgentRuntimeService } from "../../src/conversations/agent/agent-runtime.service";
import { ensureAgentsSdkBootstrap } from "../../src/conversations/agent/sdk-bootstrap";
import type {
  ActiveService,
  ServicePlanItem,
} from "../../src/conversations/agent/service-registry.service";
import type { SkillCatalogEntry } from "../../src/conversations/agent/skill-runtime";
import { instantiate, requiredValue } from "../helpers/runtime";

const conversationId = "00000000-0000-4000-8000-000000000001";
const skillId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000021";
const connectionId = "00000000-0000-4000-8000-000000000031";
const agentId = "00000000-0000-4000-8000-000000000041";
const turnId = "00000000-0000-4000-8000-000000000051";

const config = validateConfig({
  GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32).toString("base64"),
  OLLAMA_BASE_URL: "http://127.0.0.1:21434",
  OLLAMA_MODEL: "test-model",
  OLLAMA_CONTEXT_LENGTH: "32768",
  KNOWLEDGE_MAX_ROUNDS: "1",
  KNOWLEDGE_MAX_CALLS: "1",
  KNOWLEDGE_DEADLINE_MS: "10000",
  KNOWLEDGE_SYNTHESIS_RESERVE_MS: "5000",
  GOV_AGENT_MAX_TOOL_STEPS: "4",
});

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
  invoke: (runContext: unknown, input: string) => Promise<string>;
};

function callPrivate(target: AgentRuntimeService, name: string, args: unknown[]): unknown {
  const method: unknown = Reflect.get(target, name);
  if (typeof method !== "function") throw new Error(`Metode ${name} tidak tersedia`);
  const result: unknown = Reflect.apply(method, target, args);
  return result;
}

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
    const runtime = instantiate(AgentRuntimeService, [
      { query: vi.fn() },
      {},
      {},
      {},
      {},
      {},
      {},
      services,
      {},
      { getOrThrow: () => config },
    ]);
    const control = recordOf(callPrivate(runtime, "initialControl", []));
    const events: Array<Record<string, unknown>> = [];
    const sink = {
      emit: (event: Record<string, unknown>) => events.push(event),
      flush: vi.fn(() => Promise.resolve(undefined)),
    };
    const built = recordOf(
      callPrivate(runtime, "buildAgent", [
        {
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
        },
      ]),
    );
    const agent = recordOf(built["agent"]);
    const tools = arrayOf(agent["tools"]).map(recordOf);
    const registered = requiredValue(tools.find((tool) => tool["name"] === "end_service"));
    const invoke: unknown = registered["invoke"];
    if (typeof invoke !== "function") throw new Error("end_service invoke was not registered");
    const endTool: EndServiceTool = {
      name: "end_service",
      invoke: async (runContext, input) => {
        const value: unknown = await Reflect.apply(invoke, registered, [runContext, input]);
        if (typeof value !== "string") throw new Error("Hasil end_service bukan teks");
        return value;
      },
    };
    const compileInstructions = (input: Record<string, unknown>): string => {
      const value = callPrivate(runtime, "compileInstructions", [input]);
      if (typeof value !== "string") throw new Error("Instruksi bukan teks");
      return value;
    };
    return { services, control, events, sink, endTool, compileInstructions };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("closes the session, clears the pending card, and updates the plan after persistence", async () => {
    const { services, control, events, endTool } = setup();
    const pending = { kind: "service_offer", offerId: "offer-1" };
    control["pendingPrompt"] = pending;
    services.end.mockResolvedValue(2);
    services.setPlanStatus.mockResolvedValue(undefined);

    const result = await endTool.invoke({}, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.end).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).toHaveBeenCalledWith({
      conversationId,
      skillId,
      status: "completed",
    });
    expect(control["serviceEnded"]).toBe(true);
    expect(control["pendingPrompt"]).toBeNull();
    expect(control["publicState"]).toBe("active");
    expect(events).toContainEqual({ version: 1, type: "state", state: "active" });
    expect(result).toContain("Permohonan Informasi");
    expect(result).toContain("PPID");
    expect(result).toContain("sudah diakhiri");
    expect(result).not.toContain("belum berhasil");

    const repeated = await endTool.invoke({}, "{}");
    expect(repeated).toContain("sudah diakhiri");
    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.setPlanStatus).toHaveBeenCalledTimes(1);
  });

  it("keeps the active service and pending card when services.end() fails and the session stays active", async () => {
    const { services, control, events, endTool } = setup();
    const pending = { kind: "service_offer", offerId: "offer-1" };
    control["pendingPrompt"] = pending;
    services.end.mockRejectedValue(new Error("database timeout"));
    services.loadState.mockResolvedValue({
      active: activeService,
      pendingOffer: null,
      activationVersion: activeService.activationVersion,
    });

    const result = await endTool.invoke({}, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.loadState).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).not.toHaveBeenCalled();
    expect(control["serviceEnded"]).toBe(false);
    expect(control["pendingPrompt"]).toBe(pending);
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
    control["pendingPrompt"] = { kind: "service_offer", offerId: "offer-1" };
    services.end.mockRejectedValue(new Error("response lost"));
    services.loadState.mockResolvedValue({
      active: null,
      pendingOffer: null,
      activationVersion: activeService.activationVersion + 1,
    });
    services.setPlanStatus.mockResolvedValue(undefined);

    const result = await endTool.invoke({}, "{}");

    expect(services.loadState).toHaveBeenCalledWith(conversationId);
    expect(services.setPlanStatus).toHaveBeenCalledWith({
      conversationId,
      skillId,
      status: "completed",
    });
    expect(control["serviceEnded"]).toBe(true);
    expect(control["pendingPrompt"]).toBeNull();
    expect(result).toContain("sudah diakhiri");
  });

  it("still reports a successful close when setPlanStatus() fails after the session closed", async () => {
    const { services, control, events, endTool } = setup();
    control["pendingPrompt"] = { kind: "service_offer", offerId: "offer-1" };
    services.end.mockResolvedValue(2);
    services.setPlanStatus.mockRejectedValue(new Error("plan table unavailable"));

    const result = await endTool.invoke({}, "{}");

    expect(services.end).toHaveBeenCalledTimes(1);
    expect(services.setPlanStatus).toHaveBeenCalledTimes(1);
    expect(control["serviceEnded"]).toBe(true);
    expect(control["pendingPrompt"]).toBeNull();
    expect(control["publicState"]).toBe("active");
    expect(events).toContainEqual({ version: 1, type: "state", state: "active" });
    expect(result).toContain("sudah diakhiri");
    expect(result).toContain("penutupan sesi tersimpan");
    expect(result).toContain("rencana layanan gagal");
    expect(result).not.toContain("belum berhasil");
  });

  it("instructs the model to call end_service only for clear requests and preserve active services for questions or prohibitions", () => {
    const { compileInstructions } = setup();
    const instructions = compileInstructions({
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
