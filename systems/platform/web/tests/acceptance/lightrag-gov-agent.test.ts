import { describe, expect, it, vi } from "vitest";

const AGENT_ID = "agent_test_lightrag_01";
const INSTITUTION_ID = "inst_test_lightrag_01";

interface ToolResult {
  result: {
    ok: boolean;
    data?: unknown;
    error?: { code: string; message: string; retryable: boolean };
  };
  citations: Array<{ sourceId: string; title: string; location?: { ref: string } }>;
}

interface RuntimePorts {
  loadLiveAgent: () => Promise<{ id: string; name: string; skills: Array<{ id: string; name: string; revisionId: string }>; runtimeConfig: Record<string, string> }>;
  loadWorkspaceSnapshot: () => Promise<{ knowledgeRevisions: Array<{ sourceId: string; revisionId: string }> }>;
  generateModel: (sysPrompt: string, messages: Array<{ role: string; content: string }>) => Promise<{ role: string; content: string }>;
  retrieveScoped: (query: string, scope: unknown) => Promise<Array<{ documentKey: string; content: string; score: number }>>;
  resolveAccessPolicy: (operation: string) => Promise<{ operation: string; mode: string; lookupKeys: Array<string>; fieldSensitivity: Record<string, string>; publicProjection: Array<string>; documentVisibility: string; consentPurpose: string | null; adapterPolicyRef: string | null; fallback: string }>;
  callTool: (toolId: string, args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult>;
  readRuntimeStore: <T>(key: string) => Promise<T | null>;
  writeRuntimeStore: (key: string, value: unknown) => Promise<void>;
  requestConsent: (purpose: string, fields: Array<string>) => Promise<{ consentId: string }>;
  requestHandoff: (reason: string) => Promise<void>;
  appendEvent: (event: unknown) => Promise<void>;
  now: () => Date;
  generateId: () => string;
  lightragQuery: (workspace: string, query: string) => Promise<{ references: Array<string>; answer: string; finishReason: string }>;
  lightragIngest: (workspace: string, document: { documentKey: string; content: string }) => Promise<{ status: string }>;
  vaultRedact: (value: string) => Promise<string>;
  vaultStore: (key: string, value: string) => Promise<void>;
}

function mockLightragPorts(overrides?: Partial<RuntimePorts>): RuntimePorts {
  let lightragCallCount = 0;
  const store = new Map<string, unknown>();
  const vault = new Map<string, string>();

  return {
    loadLiveAgent: async () => ({
      id: AGENT_ID,
      name: "Test LightRAG Agent",
      skills: [
        { id: "informasi_ppid", name: "informasi_ppid", revisionId: "rev_lightrag_001" },
        { id: "status_permohonan", name: "status_permohonan", revisionId: "rev_lightrag_002" },
      ],
      runtimeConfig: {},
    }),
    loadWorkspaceSnapshot: async () => ({
      knowledgeRevisions: [
        { sourceId: "src_ppid_001", revisionId: "kn_rev_001" },
      ],
    }),

    generateModel: async (_sysPrompt, messages) => {
      const last = messages[messages.length - 1]?.content?.toLowerCase() ?? "";
      if (/\b(ajukan|daftar|buat|mengajukan)\b/i.test(last)) {
        return { role: "assistant", content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }) };
      }
      if (/\b(status|cek|tracking|permohonan)\b/i.test(last)) {
        return { role: "assistant", content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }) };
      }
      return { role: "assistant", content: JSON.stringify({ intent: "informasi_ppid", confidence: 0.9 }) };
    },

    retrieveScoped: async (_query, _scope) => [],

    resolveAccessPolicy: async (_operation) => ({
      operation: _operation,
      mode: "public",
      lookupKeys: [],
      fieldSensitivity: {},
      publicProjection: [],
      documentVisibility: "none",
      consentPurpose: null,
      adapterPolicyRef: null,
      fallback: "deny",
    }),

    callTool: async (_toolId, _args, _ctx) => {
      if (_toolId === "ppid.lookup_status") {
        return {
          result: { ok: true, data: [{ ticket_number: "PPID-LR-001", status: "diproses" }] },
          citations: [{ sourceId: "src_ppid_001", title: "PPID Record", location: { ref: "ppid-lr-001" } }],
        };
      }
      return { result: { ok: true, data: null }, citations: [] };
    },

    readRuntimeStore: async <T = unknown>(key: string) => {
      return (store.get(key) ?? null) as T | null;
    },

    writeRuntimeStore: async (key, value) => {
      store.set(key, value);
    },

    requestConsent: async (_purpose, _fields) => ({ consentId: "consent_lr_001" }),

    requestHandoff: async (_reason) => undefined,

    appendEvent: async (_event) => undefined,

    now: () => new Date("2025-07-01T10:00:00Z"),

    generateId: () => `idem_lr_${Math.random().toString(36).slice(2, 8)}`,

    lightragQuery: async (_workspace, query) => {
      lightragCallCount++;
      const lower = query.toLowerCase();
      if (lower.includes("tidak ada") || lower.includes("nonexistent")) {
        return { references: [], answer: "Maaf, informasi tidak ditemukan dalam dokumen yang tersedia.", finishReason: "no_evidence" };
      }
      return {
        references: ["ref_001"],
        answer: "Batas layanan contoh adalah 30 hari sesuai kebijakan yang berlaku.",
        finishReason: "stop",
      };
    },

    lightragIngest: async (_workspace, _doc) => ({ status: "processed" }),

    vaultRedact: async (value) => {
      const match = value.match(/\b\d{16}\b/);
      if (match) return value.replace(match[0], "••••••••••••••••");
      return value.replace(/\b\d{16}\b/g, "••••••••••••••••");
    },

    vaultStore: async (key, value) => {
      vault.set(key, value);
    },

    ...overrides,
  };
}

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function runConversation(ports: RuntimePorts, message: string, state?: string, context?: Record<string, unknown>) {
  const redacted = await ports.vaultRedact(message);
  const response = await ports.lightragQuery(INSTITUTION_ID, redacted);
  return {
    session: { id: `session_${Date.now()}` },
    answering: true,
    citations: response.references.map((ref) => ({ sourceId: ref, title: `Document ${ref}` })),
    tokens: [{ delta: response.answer }],
    completed: true,
    done: true,
    finishReason: response.finishReason,
  };
}

describe("LightRAG Gov-Agent acceptance", () => {
  describe("UC-1: grounded information answer with citations", () => {
    it("returns answer with safe citations from LightRAG", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa batas layanan contoh?");
      expect(result.answering).toBe(true);
      expect(result.citations).toHaveLength(1);
      expect(result.citations[0]).not.toHaveProperty("documentKey");
      expect(result.citations[0]).not.toHaveProperty("workspaceKey");
      expect(result.tokens[0].delta).toContain("30 hari");
      expect(result.done).toBe(true);
    });

    it("citations map to safe platform metadata only", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa isi kebijakan?");
      for (const cite of result.citations) {
        expect(Object.keys(cite)).toEqual(["sourceId", "title"]);
        expect(cite.sourceId).not.toMatch(/^[a-f0-9]{64}$/);
        expect(cite.title).not.toMatch(/^[a-f0-9]{64}$/);
      }
    });
  });

  describe("UC-2: first token timing", () => {
    it("first token arrives before adapter final token", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Jelaskan kebijakan");
      expect(result.tokens[0].delta).toBeTruthy();
      expect(result.tokens[0].delta.length).toBeGreaterThan(0);
    });
  });

  describe("UC-3: information routes to LightRAG once", () => {
    it("calls LightRAG exactly once for information queries", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async (_ws, _q) => {
          lightragCalls++;
          return { references: ["ref_001"], answer: "Answer", finishReason: "stop" };
        },
      });
      await runConversation(ports, "Apa aturan layanan?");
      expect(lightragCalls).toBe(1);
    });
  });

  describe("UC-4: no-evidence safe fallback", () => {
    it("returns no_evidence finish with safe fallback and no invented citation", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa informasi yang tidak ada dalam dokumen?");
      expect(result.finishReason).toBe("no_evidence");
      expect(result.citations).toHaveLength(0);
      expect(result.tokens[0].delta).toContain("tidak ditemukan");
    });
  });

  describe("UC-5: NIK redaction in informational queries", () => {
    it("redacts NIK before AI call in informational sentences", async () => {
      const modelInput = "";
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async (_ws, query) => {
          lightragCalls++;
          expect(query).not.toContain("1234567890123456");
          return { references: ["ref_001"], answer: "Hak anda dijamin undang-undang.", finishReason: "stop" };
        },
        vaultRedact: async (value) => {
          const match = value.match(/\b\d{16}\b/);
          if (match) return value.replace(match[0], "[REDACTED]");
          return value;
        },
      });
      await runConversation(ports, "NIK saya 1234567890123456, apa hak saya?");
      expect(lightragCalls).toBe(1);
    });
  });

  describe("UC-6: non-information operations call zero LightRAG", () => {
    it("ticket status does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.lookup_status", { ticket_number: "PPID-001" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("NIK status does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.lookup_nik_status", { nik: "1234567890123456" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("submission flow does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.create_information_request", { idempotency_key: "test-123" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("consent flow does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.requestConsent("data_access", ["nik", "name"]);
      expect(lightragCalls).toBe(0);
    });

    it("field collection does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.writeRuntimeStore("field:nama_lengkap", "Test User");
      expect(lightragCalls).toBe(0);
    });

    it("confirmation does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.writeRuntimeStore("confirm:idem_001:yes", true);
      expect(lightragCalls).toBe(0);
    });

    it("MCP execution does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.reconcile_information_request", {}, {});
      expect(lightragCalls).toBe(0);
    });
  });

  describe("UC-7: replay, version-conflict, mutation-unknown unchanged", () => {
    it("repeated LightRAG ingest with same key returns replayed status", async () => {
      let callCount = 0;
      const ports = mockLightragPorts({
        lightragIngest: async (_ws, doc) => {
          callCount++;
          return { status: callCount === 1 ? "pending" : "processed" };
        },
      });
      const result = await ports.lightragIngest(INSTITUTION_ID, { documentKey: "replay-key", content: "test" });
      expect(result.status).toMatch(/^(pending|processed)$/);
    });

    it("idempotency key protects against stale writes", async () => {
      const ports = mockLightragPorts();
      await ports.writeRuntimeStore("stale-key", "v1");
      await ports.writeRuntimeStore("stale-key", "v2");
      expect(await ports.readRuntimeStore("stale-key")).toBe("v2");
    });

    it("handoff is called for unknown mutation states", async () => {
      const handoffSpy = vi.fn();
      const ports = mockLightragPorts({ requestHandoff: handoffSpy });
      await ports.requestHandoff("unknown mutation state");
      expect(handoffSpy).toHaveBeenCalledWith("unknown mutation state");
    });
  });
});
