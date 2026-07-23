import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createPpidServer } from "../../../mcp-runtime/tests/fixtures/reference-ppid/server";
import { createCitizenRuntimePorts } from "@/lib/citizen-runtime/ports";
import { CitizenOrchestrator } from "@/lib/citizen-runtime/orchestrator";
import type { AiGateway } from "@/lib/ai/gateway";
import type { McpConnectionSecret } from "@/lib/mcp/types";
import type { RuntimePorts } from "@/lib/runtime/ports";

const AGENT_ID = "ppid_agent";
const INSTITUTION_ID = "pemkab-bojonegoro";

function makeAiMock(overrides?: Partial<AiGateway>): AiGateway {
  return {
    generate: async (request) => {
      const prompt = request.prompt.toLowerCase();
      if (prompt.includes("status") || prompt.includes("permohonan") || prompt.includes("cek")) {
        return {
          text: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
          totalDurationNs: 0,
          promptTokens: 10,
          completionTokens: 5,
        };
      }
      return {
        text: JSON.stringify({ intent: "unknown", confidence: 0.3 }),
        totalDurationNs: 0,
        promptTokens: 10,
        completionTokens: 5,
      };
    },
    embed: async () => [],
    ...overrides,
  };
}

function makeMcpSecret(endpoint: string): McpConnectionSecret {
  return {
    id: "ppid-test",
    institutionId: INSTITUTION_ID,
    endpoint,
    referenceAdapter: true,
    authType: "none",
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  };
}

const TEST_NIK = "1234567890123456";
const TEST_RINCIAN = "Data kependudukan untuk penelitian";
const UNKNOWN_INTENT_MSG = "Saya siap membantu Anda dengan informasi layanan publik. Silakan tanyakan apa yang Anda butuhkan.";

let adapter: ReturnType<typeof createPpidServer>;
let port: number;
let tmpDir: string;
let mcpSecret: McpConnectionSecret;
let previousNodeEnv: string | undefined;

async function startAdapter() {
  tmpDir = await mkdtemp(path.join(tmpdir(), "ppid-integration-"));
  adapter = createPpidServer({
    dataFile: path.join(tmpDir, "applications.json"),
    allowedOrigins: new Set(),
  });
  const server = await adapter.listen(0);
  port = (server.address() as AddressInfo).port;
  mcpSecret = makeMcpSecret(`http://127.0.0.1:${port}/mcp`);
}

async function seedPermohonan(nik: string): Promise<string> {
  const client = new Client({ name: "test-seed", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
  );
  await client.connect(transport);
  try {
    const raw = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Test User",
        nik,
        alamat: "Jl. Test No. 1",
        pekerjaan: "Wiraswasta",
        no_telpon: "081234567890",
        email: "test@example.com",
        rincian_informasi: TEST_RINCIAN,
        tujuan_penggunaan: "Penelitian mandiri",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a",
      },
    });
    const content = (raw as { content?: Array<{ text?: string }> }).content;
    const text = content?.[0]?.text;
    if (!text) throw new Error("No text content in seed response");
    const parsed = JSON.parse(text);
    if (!parsed.ok) throw new Error(`Seed failed: ${JSON.stringify(parsed)}`);
    return parsed.data.ticket_number;
  } finally {
    await client.close();
  }
}

async function createOrchestratorForTest(
  aiOverrides?: Partial<AiGateway>,
): Promise<{ ports: RuntimePorts; orchestrator: CitizenOrchestrator }> {
  const ports = createCitizenRuntimePorts({
    ai: makeAiMock(aiOverrides),
    ppidMcpConnectionSecret: mcpSecret,
    institutionId: INSTITUTION_ID,
  });
  const orchestrator = new CitizenOrchestrator(ports);
  return { ports, orchestrator };
}

beforeAll(async () => {
  previousNodeEnv = process.env.NODE_ENV;
  (process.env as Record<string, string | undefined>).NODE_ENV = "development";
  await startAdapter();
});

afterAll(async () => {
  (process.env as Record<string, string | undefined>).NODE_ENV = previousNodeEnv;
  await adapter.close();
  await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("PPID citizen conversation flow", () => {
  describe("intent detection and routing", () => {
    it("routes free text to PPID status skill and asks for identifier", async () => {
      const { orchestrator } = await createOrchestratorForTest();

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "Saya ingin cek status permohonan informasi",
      );

      expect(result.state).toBe("clarifying");
      expect(result.skill).toEqual({ id: "status_permohonan", name: "status_permohonan" });
      expect(result.prompt).not.toBeNull();
      expect(result.prompt!.type).toBe("field");
      expect(result.message.toLowerCase()).toContain("nomor tiket");
      expect(result.error).toBeNull();
    });

    it("falls back to keyword matching when AI unavailable", async () => {
      const { orchestrator } = await createOrchestratorForTest({
        generate: async () => {
          throw new Error("AI gateway unavailable");
        },
      });

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "bagaimana cara cek status permohonan?",
      );

      expect(result.state).toBe("clarifying");
      expect(result.skill).toEqual({ id: "status_permohonan", name: "status_permohonan" });
      expect(result.error).toBeNull();
    });

    it("returns completed state with generic message for unknown intent", async () => {
      const { orchestrator } = await createOrchestratorForTest({
        generate: async () => ({
          text: JSON.stringify({ intent: "unknown", confidence: 0.3 }),
          totalDurationNs: 0,
          promptTokens: 10,
          completionTokens: 5,
        }),
      });

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "halo",
      );

      expect(result.state).toBe("completed");
      expect(result.skill).toBeNull();
      expect(result.message).toBe(UNKNOWN_INTENT_MSG);
      expect(result.error).toBeNull();
    });
  });

  describe("status lookup with real adapter", () => {
    let ticketNumber: string;

    beforeAll(async () => {
      ticketNumber = await seedPermohonan(TEST_NIK);
    });

    it("accepts NIK and returns status without persisting NIK in result", async () => {
      const { orchestrator, ports } = await createOrchestratorForTest();

      const result = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "Saya ingin cek status permohonan informasi",
      );

      expect(result.state).toBe("clarifying");

      const lookupResult = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "clarifying",
        TEST_NIK,
      );

      expect(lookupResult.state).toBe("completed");
      expect(lookupResult.message).toContain(ticketNumber);
      expect(lookupResult.message).toContain(TEST_RINCIAN);
      expect(lookupResult.message).not.toContain(TEST_NIK);
      expect(lookupResult.error).toBeNull();
    });

    it("NIK is never in runtime store after clarification turn", async () => {
      const { orchestrator, ports } = await createOrchestratorForTest();

      await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "discovering",
        "Saya ingin cek status permohonan informasi",
      );

      const storeKey = `draft:${AGENT_ID}:${INSTITUTION_ID}`;
      const storedDraft = await ports.readRuntimeStore<Record<string, unknown>>(storeKey);
      if (storedDraft) {
        expect((storedDraft as Record<string, unknown>).nik).toBeUndefined();
      }
    });

    it("handles adapter returning empty results gracefully", async () => {
      const { orchestrator } = await createOrchestratorForTest();

      const lookupResult = await orchestrator.processTurn(
        AGENT_ID,
        INSTITUTION_ID,
        "clarifying",
        "NONEXISTENT-TICKET",
      );

      expect(lookupResult.state).toBe("completed");
      expect(lookupResult.message.toLowerCase()).toContain("tidak ditemukan");
      expect(lookupResult.error).toBeNull();
    });
  });
});
