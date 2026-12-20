import { describe, expect, it, vi } from "vitest";
import {
  restrictConnectionTools,
  type AgentMcpConnection,
} from "../../src/conversations/agent/agent-mcp";
import {
  ServiceRegistryService,
  serviceOfferPrompt,
  servicePlanSummary,
  type ActiveService,
  type PendingServiceOffer,
} from "../../src/conversations/agent/service-registry.service";

function connection(): AgentMcpConnection {
  return {
    id: "connection-a",
    name: "Instansi A",
    protocolRevision: null,
    capabilities: {},
    tools: [
      {
        id: "tool-shared",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.status",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "read",
        operationRole: "read",
        platformOnly: false,
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: null,
        reconcileTool: null,
        formContract: null,
        formUiResource: null,
        mcpApp: null,
      },
      {
        id: "tool-a",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.a",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "read",
        operationRole: "read",
        platformOnly: false,
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: null,
        reconcileTool: null,
        formContract: null,
        formUiResource: null,
        mcpApp: null,
      },
      {
        id: "tool-b",
        connectionId: "connection-a",
        connectionName: "Instansi A",
        name: "layanan.b",
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
        operationClass: "transaction",
        operationRole: "submission",
        platformOnly: false,
        reviewMetadata: null,
        documentPolicy: {},
        validationTool: "layanan.validate_b",
        reconcileTool: null,
        formContract: null,
        formUiResource: null,
        mcpApp: null,
      },
    ],
    readOnlyTools: [],
    transactionTools: [],
    skills: [],
    secret: {
      id: "connection-a",
      endpoint: "https://example.test/mcp",
      referenceAdapter: false,
      authType: "none",
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    },
  };
}

describe("service tool grants", () => {
  it("keeps only tools granted to the active revision", () => {
    const restricted = restrictConnectionTools(
      [connection()],
      [
        { connectionId: "connection-a", toolName: "layanan.status" },
        { connectionId: "connection-a", toolName: "layanan.b" },
      ],
    );
    expect(restricted).toHaveLength(1);
    expect(restricted[0]?.tools.map((tool) => tool.name)).toEqual(["layanan.status", "layanan.b"]);
    expect(restricted[0]?.readOnlyTools.map((tool) => tool.name)).toEqual(["layanan.status"]);
    expect(restricted[0]?.transactionTools.map((tool) => tool.name)).toEqual(["layanan.b"]);
  });

  it("drops a connection when no tool is granted", () => {
    expect(restrictConnectionTools([connection()], [])).toEqual([]);
  });

  it("does not open another service's status or submission tools", () => {
    const base = connection();
    const withServices: AgentMcpConnection = {
      ...base,
      tools: [
        {
          ...requiredValue(base.tools[0]),
          id: "tool-list",
          name: "dukcapil.list_services",
          capabilityMetadata: {},
        },
        {
          ...requiredValue(base.tools[0]),
          id: "tool-validate-ktp",
          name: "dukcapil.validate_e_ktp",
          capabilityMetadata: {
            "gov.gemastik/skillUri": "skill://dukcapil/ktp-elektronik/SKILL.md",
          },
        },
        {
          ...requiredValue(base.tools[1]),
          id: "tool-status",
          name: "dukcapil.get_application_status",
          capabilityMetadata: {
            "gov.gemastik/skillUri": "skill://dukcapil/status-dukcapil/SKILL.md",
          },
        },
        {
          ...requiredValue(base.tools[2]),
          id: "tool-submit-ktp",
          name: "dukcapil.submit_e_ktp",
          capabilityMetadata: {
            "gov.gemastik/skillUri": "skill://dukcapil/ktp-elektronik/SKILL.md",
          },
        },
        {
          ...requiredValue(base.tools[0]),
          id: "tool-reconcile",
          name: "ppid.reconcile_information_request",
          operationRole: "reconciliation",
          platformOnly: true,
        },
      ],
    };
    const restricted = restrictConnectionTools(
      [withServices],
      [
        { connectionId: "connection-a", toolName: "dukcapil.list_services" },
        { connectionId: "connection-a", toolName: "dukcapil.validate_e_ktp" },
        { connectionId: "connection-a", toolName: "dukcapil.submit_e_ktp" },
        { connectionId: "connection-a", toolName: "ppid.reconcile_information_request" },
      ],
    );
    expect(restricted[0]?.tools.map((tool) => tool.name)).toEqual([
      "dukcapil.list_services",
      "dukcapil.validate_e_ktp",
      "dukcapil.submit_e_ktp",
      "ppid.reconcile_information_request",
    ]);
    expect(restricted[0]?.readOnlyTools.map((tool) => tool.name)).toEqual([
      "dukcapil.list_services",
      "dukcapil.validate_e_ktp",
    ]);
    expect(restricted[0]?.transactionTools.map((tool) => tool.name)).toEqual([
      "dukcapil.submit_e_ktp",
    ]);
  });
});

describe("service session lifecycle", () => {
  it("only reports an ended service as withdrawn when the ending was a revocation", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const dataSource = {
      query: vi.fn((sql: string, params: unknown[] = []) => {
        try {
          calls.push({ sql, params });
          return Promise.resolve([{ service_name: "Bukti Melati", institution_name: "Dukcapil" }]);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    };
    const service = new ServiceRegistryService(dataSource as never);
    const ended = await service.lastEndedService("00000000-0000-4000-8000-000000000001");
    expect(ended).toEqual({ name: "Bukti Melati", institution: "Dukcapil" });
    expect(calls[0]?.sql).toContain("s.end_reason = 'revoked'");
    expect(calls[0]?.params).toEqual(["00000000-0000-4000-8000-000000000001"]);
  });

  it("records voluntary and revoked endings through the reason-aware RPC", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const dataSource = {
      query: vi.fn((sql: string, params: unknown[] = []) => {
        try {
          calls.push({ sql, params });
          return Promise.resolve([{ end_agent_service_with_reason: 2 }]);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    };
    const service = new ServiceRegistryService(dataSource as never);
    expect(await service.end("conv")).toBe(2);
    expect(await service.end("conv", "revoked")).toBe(2);
    expect(calls[0]?.sql).toContain("end_agent_service_with_reason");
    expect(calls[0]?.params).toEqual(["conv", "voluntary"]);
    expect(calls[1]?.params).toEqual(["conv", "revoked"]);
  });
});

describe("service offer prompt", () => {
  it("projects only public offer metadata", () => {
    const active: ActiveService = {
      skillId: "skill-a",
      revisionId: "revision-a",
      connectionId: "connection-a",
      name: "Layanan A",
      institution: "Instansi A",
      revision: 1,
      digest: "digest-a",
      activationVersion: 2,
    };
    const offer: PendingServiceOffer = {
      offerId: "6a3a0ca6-7f36-4c51-95bf-aeca85faba6e",
      skillId: "skill-b",
      revisionId: "revision-b",
      connectionId: "connection-a",
      serviceName: "Layanan B",
      connectionName: "Koneksi B",
      institution: "Instansi A",
      summary: "Ringkasan publik B",
      activationVersion: 2,
      createdAt: "2026-12-11T11:45:00.000Z",
      expiresAt: "2026-12-11T12:00:00.000Z",
    };
    expect(serviceOfferPrompt(offer, active)).toEqual({
      kind: "service_offer",
      offerId: offer.offerId,
      serviceId: offer.skillId,
      serviceName: offer.serviceName,
      connectionName: "Koneksi B",
      institution: offer.institution,
      summary: offer.summary,
      switchingFrom: active.name,
      createdAt: offer.createdAt,
      expiresAt: offer.expiresAt,
    });
    expect(JSON.stringify(serviceOfferPrompt(offer, active))).not.toContain("revision-a");
  });
});
describe("service plan", () => {
  it("renders order and status without citizen data", () => {
    const summary = servicePlanSummary([
      {
        skillId: "skill-a",
        position: 0,
        serviceName: "Rekomendasi Penelitian",
        institution: "DPMPTSP",
        status: "active",
        draftOperationId: null,
        evidenceOperationId: null,
      },
      {
        skillId: "skill-b",
        position: 1,
        serviceName: "Status PPID",
        institution: "PPID",
        status: "planned",
        draftOperationId: null,
        evidenceOperationId: null,
      },
    ]);
    expect(summary).toContain("1. Rekomendasi Penelitian (DPMPTSP) · active");
    expect(summary).toContain("2. Status PPID (PPID) · planned");
    expect(summary).not.toMatch(/\d{16}/);
    expect(summary).not.toContain("NIK");
  });

  it("stores public order only and preserves the server positions", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const dataSource = {
      query: vi.fn((sql: string, params: unknown[] = []) => {
        try {
          calls.push({ sql, params });
          const items = JSON.parse(String(params[1])) as Array<{
            skillId: string;
            position: number;
            serviceName: string;
            institutionName: string;
          }>;
          return Promise.resolve(
            items.map((item) => ({
              skill_id: item.skillId,
              position: item.position,
              service_name: item.serviceName,
              institution_name: item.institutionName,
              status: "planned",
              draft_operation_id: null,
              evidence_operation_id: null,
            })),
          );
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    };
    const service = new ServiceRegistryService(dataSource as never);
    const plan = await service.replacePlan({
      conversationId: "00000000-0000-4000-8000-000000000001",
      entries: [
        {
          skillId: "00000000-0000-4000-8000-000000000011",
          serviceName: "Rekomendasi Penelitian",
          institution: "DPMPTSP",
        },
        {
          skillId: "00000000-0000-4000-8000-000000000012",
          serviceName: "Status PPID",
          institution: "PPID",
        },
      ],
    });
    expect(plan.map((item) => item.position)).toEqual([0, 1]);
    expect(calls[0]?.sql).toContain("replace_agent_service_plan");
    const stored = JSON.parse(String(calls[0]?.params[1]));
    expect(stored).toEqual([
      {
        skillId: "00000000-0000-4000-8000-000000000011",
        position: 0,
        serviceName: "Rekomendasi Penelitian",
        institutionName: "DPMPTSP",
      },
      {
        skillId: "00000000-0000-4000-8000-000000000012",
        position: 1,
        serviceName: "Status PPID",
        institutionName: "PPID",
      },
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/\d{16}/);
  });
});

describe("published revision validation", () => {
  it("records served candidates only when the skill exists in the published revision", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const dataSource = {
      query: vi.fn((sql: string, params: unknown[] = []) => {
        try {
          calls.push({ sql, params });
          return Promise.resolve([]);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    };
    const service = new ServiceRegistryService(dataSource as never);
    await service.recordServedCandidates("00000000-0000-4000-8000-000000000001", [
      "00000000-0000-4000-8000-000000000011",
    ]);
    expect(calls[0]?.sql).toContain("mcp_skill_revisions");
    expect(calls[0]?.sql).toContain("sr.revision = c.published_revision");
  });

  it("hides pending offers whose skill is no longer in the published revision or digest", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const dataSource = {
      query: vi.fn((sql: string, params: unknown[] = []) => {
        try {
          calls.push({ sql, params });
          if (sql.includes("from public.agent_service_sessions")) return Promise.resolve([]);
          return Promise.resolve([]);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      }),
    };
    const service = new ServiceRegistryService(dataSource as never);
    const state = await service.loadState("00000000-0000-4000-8000-000000000001");
    expect(state.pendingOffer).toBeNull();
    const offerCall = calls.find((call) => call.sql.includes("from public.agent_service_offers o"));
    expect(offerCall?.sql).toContain("mcp_skill_revisions");
    expect(offerCall?.sql).toContain("sr.revision = c.published_revision");
    expect(offerCall?.sql).toContain("sr.digest = o.digest");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
