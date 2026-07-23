import { describe, expect, it, vi } from "vitest";
import { CitizenOrchestrator } from "@/lib/citizen-runtime/orchestrator";
import { createMockRuntimePorts } from "../../tests/fixtures/runtime-contract";
import type { RuntimePorts } from "@/lib/runtime/ports";
import type { RuntimeState } from "@/lib/runtime/types";

const AGENT_ID = "ppid_agent";
const INSTITUTION_ID = "pemkab-bojonegoro";
const DEFAULT_STATE: RuntimeState = "discovering";

function makeMockPorts(overrides: Partial<RuntimePorts> = {}): RuntimePorts {
  const base = createMockRuntimePorts();
  return { ...base, ...overrides };
}

describe("CitizenOrchestrator", () => {
  describe("intent detection", () => {
    it("routes 'status permohonan' query to PPID status skill", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "Saya ingin cek status permohonan informasi",
      );

      expect(result.skill).toEqual({ id: "status_permohonan", name: "status_permohonan" });
      expect(result.agent).not.toBeNull();
      expect(result.agent!.id).toBe(AGENT_ID);
    });

    it("falls back to keyword matching when AI is unavailable", async () => {
      const ports = makeMockPorts({
        generateModel: async () => {
          throw new Error("AI unavailable");
        },
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "bagaimana cara cek status permohonan?",
      );

      expect(result.skill).toEqual({ id: "status_permohonan", name: "status_permohonan" });
    });
  });

  describe("identifier collection", () => {
    it("asks for identifier when none provided", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "Saya ingin cek status permohonan informasi",
      );

      expect(result.state).toBe("clarifying");
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("field");
      expect(result.message).toContain("nomor tiket");
    });

    it("processes ticket number input in clarifying state", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
        callTool: async () => ({
          result: {
            ok: true,
            data: [
              {
                ticket_number: "TKT-001",
                rincian_informasi: "Data anggaran desa",
                status: "Diproses",
                created_at: "2025-06-01",
                processed_at: "2025-06-02",
                admin_response: null,
                rejection_reason: null,
              },
            ],
          },
          citations: [],
        }),
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "clarifying",
        "TKT-001",
      );

      expect(result.state).toBe("completed");
      expect(result.message).toContain("TKT-001");
      expect(result.message).toContain("Data anggaran desa");
      expect(result.message).toContain("Diproses");
      expect(result.error).toBeNull();
    });
  });

  describe("status lookup", () => {
    it("returns formatted status result", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
        callTool: async () => ({
          result: {
            ok: true,
            data: [
              {
                ticket_number: "TKT-001",
                rincian_informasi: "Data anggaran desa",
                status: "Selesai",
                created_at: "2025-06-01",
                processed_at: "2025-06-05",
                admin_response: "Dokumen sudah tersedia",
                rejection_reason: null,
              },
            ],
          },
          citations: [],
        }),
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "Cek status permohonan saya",
        { ticketNumber: "TKT-001" },
      );

      expect(result.state).toBe("completed");
      expect(result.message).toContain("TKT-001");
      expect(result.message).toContain("Selesai");
      expect(result.message).toContain("Dokumen sudah tersedia");
      expect(result.error).toBeNull();
    });

    it("does not include NIK in the returned result message", async () => {
      const testNik = "1234567890123456";
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
        callTool: async (toolId, args) => {
          expect(args.nik).toBe(testNik);
          return {
            result: {
              ok: true,
              data: [
                {
                  ticket_number: "TKT-NIK-001",
                  rincian_informasi: "Data kependudukan",
                  status: "Diproses",
                  created_at: "2025-06-01",
                  processed_at: null,
                  admin_response: null,
                  rejection_reason: null,
                },
              ],
            },
            citations: [],
          };
        },
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "clarifying",
        testNik,
      );

      expect(result.state).toBe("completed");
      expect(result.message).not.toContain(testNik);
      expect(result.message).toContain("TKT-NIK-001");
    });
  });

  describe("information request flow", () => {
    const VALID_NIK = "1234567890123456";
    const MOCK_TICKET = "TKT-PPID-2025-00123";

    const COMPLETE_FIELDS = {
      nama_lengkap: "John Doe",
      nik: VALID_NIK,
      alamat: "Jl. Merdeka No. 1, Bojonegoro",
      pekerjaan: "Wiraswasta",
      no_telpon: "081234567890",
      email: "john@example.com",
      rincian_informasi: "Data anggaran desa tahun 2025",
      tujuan_penggunaan: "Penelitian mandiri",
      cara_memperoleh: "salinan",
      cara_mendapatkan_salinan: "email",
    };

    function makeRequestPorts(
      validateResponse?: unknown,
      createResponse?: unknown,
      storeMap?: Map<string, unknown>,
    ) {
      const map = storeMap ?? new Map<string, unknown>();
      return makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }),
        }),
        generateId: () => "idem-001",
        readRuntimeStore: async <T>(key: string) => (map.get(key) ?? null) as T | null,
        writeRuntimeStore: async (key, value) => { map.set(key, value); },
        callTool: async (toolId, args) => {
          if (toolId === "ppid.validate_information_request") {
            if (validateResponse) {
              return validateResponse as { result: unknown; citations: [] };
            }
            return {
              result: { ok: true, data: { valid: true, missing_fields: [] } },
              citations: [],
            };
          }
          if (toolId === "ppid.create_information_request") {
            if (createResponse) {
              return createResponse as { result: unknown; citations: [] };
            }
            return {
              result: {
                ok: true,
                data: { status: "submitted", ticket_number: MOCK_TICKET },
              },
              citations: [],
            };
          }
          if (toolId === "ppid.reconcile_information_request") {
            return {
              result: {
                ok: true,
                data: [{ ticket_number: MOCK_TICKET, status: "submitted" }],
              },
              citations: [],
            };
          }
          return { result: { ok: true, data: null }, citations: [] };
        },
      });
    }

    it("detects ajukan_permohonan intent and starts collecting fields", async () => {
      const ports = makeRequestPorts();
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "Saya ingin mengajukan permohonan informasi",
      );

      expect(result.state).toBe("collecting");
      expect(result.skill).toEqual({ id: "informasi_ppid", name: "informasi_ppid" });
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("field");
      expect((result.prompt! as { key: string }).key).toBe("nama_lengkap");
      expect(result.error).toBeNull();
    });

    it("collects all fields progressively through the cycle", async () => {
      const ports = makeRequestPorts();
      const orchestrator = new CitizenOrchestrator(ports);

      const expectedOrder = [
        "nama_lengkap",
        "nik",
        "alamat",
        "pekerjaan",
        "no_telpon",
        "email",
        "rincian_informasi",
        "tujuan_penggunaan",
        "cara_memperoleh",
        "cara_mendapatkan_salinan",
      ];

      const collectedFields: Record<string, unknown> = {};

      for (let i = 0; i < expectedOrder.length; i++) {
        const key = expectedOrder[i];
        const value = COMPLETE_FIELDS[key as keyof typeof COMPLETE_FIELDS];
        collectedFields[key] = value;

        const result = await orchestrator.processTurn(
          AGENT_ID,
          INSTITUTION_ID,
          "collecting",
          `field:${key}=${value}`,
          { collectedFields },
        );

        if (i < expectedOrder.length - 1) {
          expect(result.state).toBe("collecting");
          expect(result.prompt).not.toBeNull();
          expect(result.prompt!.type).toBe("field");
          expect((result.prompt! as { key: string }).key).toBe(expectedOrder[i + 1]);
        } else {
          expect(result.state).toBe("reviewing");
          expect(result.prompt).not.toBeNull();
          expect(result.prompt!.type).toBe("review");
        }
        expect(result.error).toBeNull();
      }
    });

    it("returns validation error and stays on same field prompt", async () => {
      const ports = makeRequestPorts(
        {
          result: {
            ok: false,
            error: {
              code: "INVALID_INPUT",
              message: "NIK harus 16 digit angka",
              retryable: false,
            },
          },
          citations: [],
        },
      );
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "collecting",
        "field:nik=invalid",
        { collectedFields: { nama_lengkap: "John" } },
      );

      expect(result.state).toBe("collecting");
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("field");
      expect((result.prompt! as { key: string }).key).toBe("nik");
      expect(result.message).toContain("NIK harus 16 digit angka");
      expect(result.error).toBeNull();
    });

    it("shows review with all field values when collection complete", async () => {
      const ports = makeRequestPorts();
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "reviewing",
        "review:accept",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("confirmation_pending");
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("confirmation");
      const prompt = result.prompt! as { confirmationId: string; summary: string };
      expect(prompt.summary).toContain("John Doe");
      expect(prompt.summary).toContain("Data anggaran desa");
    });

    it("handles review edit and returns to collecting for specific field", async () => {
      const ports = makeRequestPorts();
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "reviewing",
        "review:edit:email",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("collecting");
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("field");
      expect((result.prompt! as { key: string }).key).toBe("email");
      expect(result.error).toBeNull();
    });

    it("creates request with idempotency key on confirmation", async () => {
      const storeMap = new Map<string, unknown>();
      const ports = makeRequestPorts(undefined, undefined, storeMap);
      const orchestrator = new CitizenOrchestrator(ports);

      await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "reviewing",
        "review:accept",
        { collectedFields: COMPLETE_FIELDS },
      );

      const storedIdem = await ports.readRuntimeStore<string>(
        `idempotency:${AGENT_ID}:${INSTITUTION_ID}`,
      );
      expect(storedIdem).toBe("idem-001");

      const execResult = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "executing",
        "",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(execResult.state).toBe("case_created");
      expect(execResult.message).toContain(MOCK_TICKET);
      expect(execResult.caseReference).not.toBeNull();
      expect(execResult.caseReference!.externalReference).toBe(MOCK_TICKET);
      expect(execResult.error).toBeNull();
    });

    it("handles duplicate status from create tool", async () => {
      const ports = makeRequestPorts(
        undefined,
        {
          result: {
            ok: true,
            data: { status: "duplicate", ticket_number: "TKT-EXISTING-001" },
          },
          citations: [],
        },
      );
      const orchestrator = new CitizenOrchestrator(ports);

      await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "reviewing",
        "review:accept",
        { collectedFields: COMPLETE_FIELDS },
      );

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "executing",
        "",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("case_created");
      expect(result.message).toContain("sudah pernah diajukan");
      expect(result.message).toContain("TKT-EXISTING-001");
      expect(result.error).toBeNull();
    });

    it("reconciles after timeout and succeeds", async () => {
      let callCount = 0;
      const storeMap = new Map<string, unknown>();
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }),
        }),
        generateId: () => "idem-reconcile",
        readRuntimeStore: async <T>(key: string) => (storeMap.get(key) ?? null) as T | null,
        writeRuntimeStore: async (key, value) => { storeMap.set(key, value); },
        callTool: async (toolId, args) => {
          callCount++;
          if (toolId === "ppid.validate_information_request") {
            return { result: { ok: true, data: { valid: true, missing_fields: [] } }, citations: [] };
          }
          if (toolId === "ppid.create_information_request") {
            throw new Error("timeout: request took too long");
          }
          if (toolId === "ppid.reconcile_information_request") {
            storeMap.set(`ticket:${AGENT_ID}:${INSTITUTION_ID}`, MOCK_TICKET);
            return {
              result: {
                ok: true,
                data: [{ ticket_number: MOCK_TICKET, status: "submitted" }],
              },
              citations: [],
            };
          }
          return { result: { ok: true, data: null }, citations: [] };
        },
      });
      const orchestrator = new CitizenOrchestrator(ports);

      storeMap.set(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "idem-reconcile");
      storeMap.set(`ticket:${AGENT_ID}:${INSTITUTION_ID}`, MOCK_TICKET);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "executing",
        "",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("case_created");
      expect(result.caseReference).not.toBeNull();
      expect(result.caseReference!.externalReference).toBe(MOCK_TICKET);
      expect(callCount).toBe(2);
    });

    it("never stores NIK in runtime store", async () => {
      const storeMap = new Map<string, unknown>();
      const writtenKeys: string[] = [];
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }),
        }),
        generateId: () => "idem-nik-test",
        readRuntimeStore: async <T>(key: string) => (storeMap.get(key) ?? null) as T | null,
        writeRuntimeStore: async (key, value) => {
          storeMap.set(key, value);
          writtenKeys.push(key);
          if (key.startsWith("draft:")) {
            const stored = value as Record<string, unknown>;
            expect(stored.nik).toBeUndefined();
          }
        },
        callTool: async (toolId) => {
          if (toolId === "ppid.validate_information_request") {
            return { result: { ok: true, data: { valid: true, missing_fields: [] } }, citations: [] };
          }
          if (toolId === "ppid.create_information_request") {
            return {
              result: {
                ok: true,
                data: { status: "submitted", ticket_number: MOCK_TICKET },
              },
              citations: [],
            };
          }
          return { result: { ok: true, data: null }, citations: [] };
        },
      });
      const orchestrator = new CitizenOrchestrator(ports);

      await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "collecting",
        "field:nik=1234567890123456",
        { collectedFields: { nama_lengkap: "Test", nik: "1234567890123456" } },
      );

      for (const key of writtenKeys) {
        if (key.startsWith("draft:")) {
          const stored = await ports.readRuntimeStore<Record<string, unknown>>(key);
          if (stored) {
            expect((stored as Record<string, unknown>).nik).toBeUndefined();
          }
        }
      }
    });

    it("handles failed create MCP call with TEMPORARY_FAILURE", async () => {
      const storeMap = new Map<string, unknown>();
      storeMap.set(`idempotency:${AGENT_ID}:${INSTITUTION_ID}`, "idem-fail");
      const ports = makeRequestPorts(
        undefined,
        {
          result: {
            ok: false,
            error: { code: "TEMPORARY_FAILURE", message: "Service temporarily unavailable", retryable: true },
          },
          citations: [],
        },
        storeMap,
      );
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "executing",
        "",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("failed");
      expect(result.error).not.toBeNull();
      expect(result.error!.code).toBe("TEMPORARY_FAILURE");
      expect(result.error!.retryable).toBe(true);
    });

    it("rejects confirmation when user declines", async () => {
      const ports = makeRequestPorts();
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "confirmation_pending",
        "confirm:idem-001:no",
        { collectedFields: COMPLETE_FIELDS },
      );

      expect(result.state).toBe("reviewing");
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("review");
    });
  });

  describe("error handling", () => {
    it("returns error when MCP adapter fails", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
        callTool: async () => ({
          result: {
            ok: false,
            error: { code: "TEMPORARY_FAILURE", message: "Service unavailable", retryable: true },
          },
          citations: [],
        }),
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "Cek status permohonan saya",
        { ticketNumber: "TKT-001" },
      );

      expect(result.state).toBe("failed");
      expect(result.error).not.toBeNull();
      expect(result.error!.code).toBe("TEMPORARY_FAILURE");
      expect(result.error!.retryable).toBe(true);
      expect(result.message).toContain("Gagal");
    });

    it("handles tool call exception gracefully", async () => {
      const ports = makeMockPorts({
        generateModel: async () => ({
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        }),
        callTool: async () => {
          throw new Error("Connection refused");
        },
      });
      const orchestrator = new CitizenOrchestrator(ports);

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        DEFAULT_STATE,
        "Cek status permohonan",
        { ticketNumber: "TKT-001" },
      );

      expect(result.state).toBe("failed");
      expect(result.error).not.toBeNull();
      expect(result.error!.code).toBe("LOOKUP_ERROR");
    });
  });
});
