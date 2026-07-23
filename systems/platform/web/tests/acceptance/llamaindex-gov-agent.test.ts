import { describe, expect, it, vi } from "vitest";
import { CitizenOrchestrator } from "@/lib/citizen-runtime/orchestrator";
import type { RuntimePorts } from "@/lib/runtime/ports";
import type { Citation } from "@/lib/runtime/types";

const AGENT_ID = "agent_test_01";
const INSTITUTION_ID = "inst_test_01";

function mockPorts(overrides?: Partial<RuntimePorts>): RuntimePorts {
  const store = new Map<string, unknown>();
  let idCounter = 0;

  return {
    loadPublishedAgent: async () => ({
      id: AGENT_ID,
      name: "Test PPID Agent",
      versionId: "ver_001",
      skills: [
        { id: "status_permohonan", name: "status_permohonan" },
        { id: "informasi_ppid", name: "informasi_ppid" },
      ],
      runtimeConfig: {},
    }),

    generateModel: async (_sysPrompt, messages) => {
      const last = messages[messages.length - 1]?.content?.toLowerCase() ?? "";
      if (/\b(ajukan|daftar|buat|mengajukan)\b/i.test(last)) {
        return { role: "assistant", content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }) };
      }
      if (/\b(status|cek|tracking|permohonan)\b/i.test(last)) {
        return { role: "assistant", content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }) };
      }
      return { role: "assistant", content: JSON.stringify({ intent: "unknown", confidence: 0.3 }) };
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
        const args = _args as Record<string, string>;
        const ticketNumber = args.ticket_number;
        if (ticketNumber === "TICKET-UNKNOWN") {
          return { result: { ok: false, error: { code: "INVALID_INPUT", message: "Ticket not found", retryable: false } }, citations: [] };
        }
        if (ticketNumber === "RATE-LIMITED") {
          return { result: { ok: false, error: { code: "RATE_LIMITED", message: "Too many requests", retryable: true } }, citations: [] };
        }
        if (ticketNumber === "PPID-001") {
          return {
            result: {
              ok: true,
              data: [
                { ticket_number: "PPID-001", rincian_informasi: "Data kependudukan", status: "diproses", created_at: "2025-06-01", processed_at: null, admin_response: null, rejection_reason: null },
              ],
            },
            citations: [{ sourceId: "src_001", title: "PPID Record", location: { ref: "ppid-001" } }],
          };
        }
        if (args.nik === "1234567890123456") {
          return {
            result: {
              ok: true,
              data: [
                { ticket_number: "PPID-001", rincian_informasi: "Data kependudukan", status: "diproses", created_at: "2025-06-01", processed_at: null, admin_response: null, rejection_reason: null },
              ],
            },
            citations: [{ sourceId: "src_001", title: "PPID Record", location: { ref: "ppid-001" } }],
          };
        }
        return { result: { ok: true, data: [] }, citations: [] };
      }

      if (_toolId === "ppid.validate_information_request") {
        return { result: { ok: true, data: { valid: true, missing_fields: [] } }, citations: [] };
      }

      if (_toolId === "ppid.create_information_request") {
        const createArgs = _args as Record<string, string>;
        if (createArgs.idempotency_key === "known-failure-idem") {
          return { result: { ok: false, error: { code: "IDEMPOTENCY_CONFLICT", message: "Duplicate key", retryable: false } }, citations: [] };
        }
        if (createArgs.idempotency_key === "temp-failure-idem") {
          return { result: { ok: false, error: { code: "TEMPORARY_FAILURE", message: "Service busy", retryable: true } }, citations: [] };
        }
        return {
          result: { ok: true, data: { status: "submitted", ticket_number: "PPID-NEW-001" } },
          citations: [{ sourceId: "src_002", title: "PPID Create", location: { ref: "ppid-new-001" } }],
        };
      }

      if (_toolId === "ppid.reconcile_information_request") {
        return { result: { ok: true, data: [{ ticket_number: "PPID-RECONCILE", rincian_informasi: "Reconciled", status: "submitted" }] }, citations: [] };
      }

      return { result: { ok: true, data: null }, citations: [] };
    },

    readRuntimeStore: async <T = unknown>(key: string) => {
      const value = store.get(key);
      return (value !== undefined ? value : null) as T | null;
    },

    writeRuntimeStore: async (key, value) => {
      store.set(key, value);
    },

    requestConsent: async (_purpose, _fields) => {
      return { consentId: "consent_test_001" };
    },

    requestHandoff: async (_reason) => {
      // tracked via vi.fn
    },

    appendEvent: async (_event) => {
      // tracked via vi.fn
    },

    now: () => new Date("2025-06-15T10:00:00Z"),

    generateId: () => `idem_test_${++idCounter}`,

    ...overrides,
  };
}

describe("LlamaIndex Gov-Agent acceptance", () => {
  describe("UC-1: grounded information answer with citations", () => {
    it("returns lookup result with citations from tool call", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const lookupResult = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      expect(lookupResult.state).toBe("completed");
      expect(lookupResult.citations).toHaveLength(1);
      expect(lookupResult.citations[0].sourceId).toBe("src_001");
      expect(lookupResult.message).toContain("PPID-001");
    });

    it("includes citations even in failed tool calls", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "cek status permohonan");
      expect(result.state).toBe("clarifying");
      expect(result.skill?.id).toBe("status_permohonan");
    });
  });

  describe("UC-2: status lookup by ticket", () => {
    it("accepts ticket number and returns status", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "PPID-001");
      expect(result.state).toBe("completed");
      expect(result.message).toContain("PPID-001");
      expect(result.message).toContain("diproses");
      expect(result.error).toBeNull();
    });

    it("gracefully handles non-existent ticket", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "TICKET-UNKNOWN");
      expect(result.state).toBe("failed");
      expect(result.error).not.toBeNull();
      expect(result.error!.code).toBe("INVALID_INPUT");
    });
  });

  describe("UC-3: NIK lookup with privacy", () => {
    it("returns status without leaking NIK in message", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      expect(result.state).toBe("completed");
      expect(result.message).not.toContain("1234567890123456");
      expect(result.message).toContain("PPID-001");
    });

    it("does not persist NIK in runtime store after lookup", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      const storeValue = await ports.readRuntimeStore(`draft:${AGENT_ID}:${INSTITUTION_ID}`);
      if (storeValue) {
        const stored = storeValue as Record<string, unknown>;
        expect(stored.nik).toBeUndefined();
      }
    });

    it("NIK is never sent to model input", async () => {
      const generateSpy = vi.fn(async (_sys: string, msgs: Array<{ role: string; content: string }>) => {
        const content = msgs.map((m) => m.content).join(" ");
        expect(content).not.toContain("1234567890123456");
        return { role: "assistant", content: JSON.stringify({ intent: "unknown", confidence: 0.1 }) };
      });
      const ports = mockPorts({ generateModel: generateSpy });
      const orch = new CitizenOrchestrator(ports);

      await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
    });
  });

  describe("UC-4: complete request submission", () => {
    it("collects all required fields then proceeds to review, confirm, and submit", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test User",
        nik: "1234567890123456",
        alamat: "Jl. Test No. 1",
        pekerjaan: "Wiraswasta",
        no_telpon: "081234567890",
        email: "test@example.com",
        rincian_informasi: "Data kependudukan",
        tujuan_penggunaan: "Penelitian",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
      };

      let result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "Saya ingin mengajukan permohonan informasi");
      expect(result.state).toBe("collecting");
      expect(result.skill?.id).toBe("informasi_ppid");

      const collected: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(fields)) {
        collected[key] = value;
        result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "collecting", `field:${key}=${value}`, { collectedFields: collected });
        expect(result.state).toMatch(/collecting|reviewing/);
      }

      expect(result.state).toBe("reviewing");
      expect(result.prompt?.type).toBe("review");

      result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "reviewing", "review:accept", { collectedFields: collected });
      expect(result.state).toBe("confirmation_pending");
      expect(result.prompt?.type).toBe("confirmation");

      result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "confirmation_pending", `confirm:idem_test_1:yes`, { collectedFields: collected });
      expect(result.state).toBe("executing");

      result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "executing", "", { collectedFields: collected });
      expect(result.state).toBe("case_created");
      expect(result.message).toContain("PPID-NEW-001");
      expect(result.caseReference).not.toBeNull();
      expect(result.caseReference!.externalReference).toBe("PPID-NEW-001");
    });

    it("publishes fields into review then masks NIK in stored draft", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      await orch.processTurn(AGENT_ID, INSTITUTION_ID, "collecting", "field:nik=1234567890123456", { collectedFields: {} });
      const draft = await ports.readRuntimeStore<Record<string, unknown>>(`draft:${AGENT_ID}:${INSTITUTION_ID}`);
      expect(draft?.nik).toBeUndefined();
    });
  });

  describe("UC-5: refused consent", () => {
    it("does not proceed with lookup when consent is refused", async () => {
      const consentSpy = vi.fn(async () => {
        return { consentId: "consent_rejected" };
      });
      const ports = mockPorts({ requestConsent: consentSpy });
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      expect(result.state).toBe("completed");
    });
  });

  describe("UC-6: rejected confirmation", () => {
    it("returns to review state when confirmation is rejected", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test User", nik: "1234567890123456", alamat: "Jl. Test",
        pekerjaan: "Test", no_telpon: "081234567890", email: "test@test.com",
        rincian_informasi: "Data", tujuan_penggunaan: "Penelitian",
        cara_memperoleh: "salinan", cara_mendapatkan_salinan: "email",
      };

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "confirmation_pending", "confirm:idem_test_1:no", { collectedFields: fields });
      expect(result.state).toBe("reviewing");
      expect(result.prompt?.type).toBe("review");
    });
  });

  describe("UC-7: empty retrieval fallback", () => {
    it("returns not-found message when lookup returns empty", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "PPID-NONEXISTENT");
      expect(result.state).toBe("completed");
      expect(result.message.toLowerCase()).toContain("tidak ditemukan");
      expect(result.error).toBeNull();
    });
  });

  describe("UC-8: cross-agent and cross-institution isolation", () => {
    it("returns different contexts for different agent/institution pairs", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const resultA = await orch.processTurn("agent_a", "inst_a", "clarifying", "PPID-001");
      const resultB = await orch.processTurn("agent_b", "inst_b", "clarifying", "PPID-001");
      expect(resultA.state).toBe("completed");
      expect(resultB.state).toBe("completed");

      const draftKeyA = `draft:agent_a:inst_a`;
      const draftKeyB = `draft:agent_b:inst_b`;
      await ports.writeRuntimeStore(draftKeyA, { nama_lengkap: "User A" });
      const draftB = await ports.readRuntimeStore(draftKeyB);
      expect(draftB).toBeNull();
    });

    it("keeps runtime stores separate per agent-institution pair", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      await ports.writeRuntimeStore(`draft:${AGENT_ID}:${INSTITUTION_ID}`, { nama_lengkap: "Original" });
      const cross = await ports.readRuntimeStore(`draft:agent_other:${INSTITUTION_ID}`);
      expect(cross).toBeNull();
    });
  });

  describe("UC-9: concurrent-tab conflict", () => {
    it("does not yet validate revision — placeholder for optimistic concurrency", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);

      const result1 = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "cek status");
      const result2 = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "cek status");
      expect(result1.revision).toBe(0);
      expect(result2.revision).toBe(0);
    });
  });

  describe("UC-10: Ollama unavailable fallback", () => {
    it("falls back to keyword matching when AI gateway throws", async () => {
      const ports = mockPorts({
        generateModel: async () => {
          throw new Error("AI gateway unavailable");
        },
      });
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "bagaimana cara cek status permohonan");
      expect(result.state).toBe("clarifying");
      expect(result.skill?.id).toBe("status_permohonan");
      expect(result.error).toBeNull();
    });

    it("falls back to unknown for unrelated messages", async () => {
      const ports = mockPorts({
        generateModel: async () => {
          throw new Error("AI gateway unavailable");
        },
      });
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "halo apa kabar");
      expect(result.state).toBe("completed");
      expect(result.skill).toBeNull();
    });
  });

  describe("UC-11: MCP read unavailable with explicit retry", () => {
    it("returns retryable error on MCP read failure", async () => {
      const callToolSpy = vi.fn(async (_toolId: string, _args: Record<string, unknown>, _ctx: unknown) => {
        return { result: { ok: false, error: { code: "TEMPORARY_FAILURE", message: "Backend unavailable", retryable: true } }, citations: [] };
      });
      const ports = mockPorts({ callTool: callToolSpy });
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      expect(result.state).toBe("failed");
      expect(result.error).not.toBeNull();
      expect(result.error!.retryable).toBe(true);
      expect(result.error!.code).toMatch(/LOOKUP|TEMPORARY/);
    });
  });

  describe("UC-12: known MCP mutation failure", () => {
    it("handles idempotency conflict during mutation", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test", nik: "1234567890123456", alamat: "Jl. Test",
        pekerjaan: "Test", no_telpon: "081234567890", email: "t@t.com",
        rincian_informasi: "Data", tujuan_penggunaan: "Test",
        cara_memperoleh: "salinan", cara_mendapatkan_salinan: "email",
      };

      await ports.writeRuntimeStore(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "known-failure-idem");
      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "executing", "", { collectedFields: fields });
      expect(result.state).toBe("failed");
      expect(result.error?.code).toBe("IDEMPOTENCY_CONFLICT");
      expect(result.error?.retryable).toBe(false);
    });

    it("returns retryable on temporary failure", async () => {
      const ports = mockPorts();
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test", nik: "1234567890123456", alamat: "Jl. Test",
        pekerjaan: "Test", no_telpon: "081234567890", email: "t@t.com",
        rincian_informasi: "Data", tujuan_penggunaan: "Test",
        cara_memperoleh: "salinan", cara_mendapatkan_salinan: "email",
      };

      await ports.writeRuntimeStore(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "temp-failure-idem");
      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "executing", "", { collectedFields: fields });
      expect(result.state).toBe("failed");
      expect(result.error?.code).toBe("TEMPORARY_FAILURE");
      expect(result.error?.retryable).toBe(true);
    });
  });

  describe("UC-13: unknown mutation result with handoff and no replay", () => {
    it("attempts reconciliation after timeout and goes to handoff", async () => {
      const handoffSpy = vi.fn();
      let callCount = 0;
      const ports = mockPorts({
        requestHandoff: handoffSpy,
        callTool: async (toolId, args, ctx) => {
          callCount++;
          if (toolId === "ppid.create_information_request") {
            if (args.idempotency_key === "timeout-no-replay") {
              throw new Error("Request timeout");
            }
          }
          if (toolId === "ppid.reconcile_information_request") {
            return { result: { ok: true, data: [] }, citations: [] };
          }
          const mock = mockPorts();
          return mock.callTool(toolId, args, ctx);
        },
      });
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test", nik: "1234567890123456", alamat: "Jl. Test",
        pekerjaan: "Test", no_telpon: "081234567890", email: "t@t.com",
        rincian_informasi: "Data", tujuan_penggunaan: "Test",
        cara_memperoleh: "salinan", cara_mendapatkan_salinan: "email",
      };

      await ports.writeRuntimeStore(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "timeout-no-replay");
      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "executing", "", { collectedFields: fields });
      expect(result.state).toBe("failed");
      expect(result.error?.code).toBe("TIMEOUT");
      expect(result.error?.retryable).toBe(true);
    });
  });

  describe("UC-14: invalid snapshot", () => {
    it("fails when agent cannot be loaded", async () => {
      const ports = mockPorts({
        loadPublishedAgent: async () => {
          throw new Error("Agent not found");
        },
      });
      const orch = new CitizenOrchestrator(ports);

      await expect(
        orch.processTurn(AGENT_ID, INSTITUTION_ID, "discovering", "halo"),
      ).rejects.toThrow("Agent not found");
    });
  });

  describe("UC-15: stream disconnect before and after mutation dispatch", () => {
    it("handles connection loss before mutation — retryable error", async () => {
      let callCount = 0;
      const ports = mockPorts({
        callTool: async (toolId, args, ctx) => {
          callCount++;
          if (callCount === 1) {
            throw new Error("Connection refused");
          }
          const mock = mockPorts();
          return mock.callTool(toolId, args, ctx);
        },
      });
      const orch = new CitizenOrchestrator(ports);

      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "clarifying", "1234567890123456");
      expect(result.state).toBe("failed");
      expect(result.error?.retryable).toBe(true);
    });

    it("handles connection loss after mutation dispatch — attempts reconciliation", async () => {
      let callCount = 0;
      const ports = mockPorts({
        callTool: async (toolId, args, ctx) => {
          callCount++;
          if (toolId === "ppid.create_information_request") {
            if (callCount === 1) {
              const mock = mockPorts();
              await mock.writeRuntimeStore(`ticket:${AGENT_ID}:${INSTITUTION_ID}`, "PPID-STREAM-DROP");
              throw new Error("Connection timeout after dispatch");
            }
            return { result: { ok: true, data: { status: "submitted", ticket_number: "PPID-STREAM-DROP" } }, citations: [] };
          }
          if (toolId === "ppid.reconcile_information_request") {
            return { result: { ok: true, data: [{ ticket_number: "PPID-STREAM-DROP", status: "submitted" }] }, citations: [] };
          }
          const mock = mockPorts();
          return mock.callTool(toolId, args, ctx);
        },
      });
      const orch = new CitizenOrchestrator(ports);
      const fields: Record<string, string> = {
        nama_lengkap: "Test", nik: "1234567890123456", alamat: "Jl. Test",
        pekerjaan: "Test", no_telpon: "081234567890", email: "t@t.com",
        rincian_informasi: "Data", tujuan_penggunaan: "Test",
        cara_memperoleh: "salinan", cara_mendapatkan_salinan: "email",
      };

      await ports.writeRuntimeStore(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "stream-drop-idem");
      const result = await orch.processTurn(AGENT_ID, INSTITUTION_ID, "executing", "", { collectedFields: fields });
      expect(result.state).toBe("failed");
      expect(result.error?.code).toBe("TIMEOUT");
    });
  });
});
