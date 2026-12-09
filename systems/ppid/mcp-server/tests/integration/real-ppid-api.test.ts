import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import { PpidClient } from "../../src/ppid/client.js";
import { createPpidMcpRuntime } from "../../src/core/runtime.js";
import { createContractValidators } from "../../src/ppid/contracts.js";
import { startRealPpidApi, type RealPpidApi } from "../helpers/real-ppid-api.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const root = resolve(__dirname, "..", "..", "..", "..", "..");

const contracts = createContractValidators({
  mcpContractPath: resolve(root, "contracts", "ppid-mcp-v2.json"),
  integrationContractPath: resolve(
    root,
    "systems",
    "ppid",
    "contracts",
    "ppid-integration-v1.json",
  ),
});

const mcpToken = "a".repeat(32);

const draft = {
  nama_lengkap: "Test User PPID",
  nik: "1234567890123456",
  alamat: "Jl. Merdeka No. 123 Jakarta Pusat",
  pekerjaan: "Pegawai Swasta",
  no_telpon: "081234567890",
  email: "testuser@example.com",
  rincian_informasi: "Data anggaran tahun 2025",
  tujuan_penggunaan: "Pengujian integrasi otomatis",
  cara_memperoleh: "salinan" as const,
  cara_mendapatkan_salinan: "email" as const,
};

const objectionDraft = {
  nomor_permohonan: "",
  nama_lengkap: "Test User PPID",
  email: "testuser@example.com",
  alamat: "Jl. Merdeka No. 123 Jakarta Pusat",
  no_telpon: "081234567890",
  jenis_keberatan: "Tidak ditanggapinya permintaan informasi" as const,
  alasan_keberatan:
    "Permohonan informasi tidak ditanggapi dalam batas waktu yang ditentukan oleh peraturan.",
  kasus_posisi:
    "Saya mengajukan permohonan informasi pada bulan Januari 2025 dan belum mendapat tanggapan hingga saat pengujian ini dilakukan.",
};

let realApi: RealPpidApi;

async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args });
  const text = (response.content as Array<{ type: string; text?: string }>).find(
    (item) => item.type === "text",
  )?.text;
  if (!text) throw new Error(`Tool ${name} returned no text envelope`);
  return JSON.parse(text) as {
    success: boolean;
    data?: unknown;
    error?: { code: string; message: string; retryable: boolean };
  };
}

async function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("real PPID API integration", () => {
  beforeAll(async () => {
    realApi = await startRealPpidApi();
  }, 30_000);

  afterAll(async () => {
    await realApi?.close();
  });

  it("discovers 8 tools over HTTP transport with Bearer auth", async () => {
    const ppidClient = new PpidClient({
      baseUrl: realApi.baseUrl,
      token: realApi.token,
      contracts,
    });
    const runtime = createPpidMcpRuntime({
      createServer: async () => createPpidMcpServer(ppidClient, contracts),
      readiness: () => ppidClient.ready(new AbortController().signal),
      accessTokens: [mcpToken],
      rateLimitPerMinute: 1000,
      allowedOrigins: [],
      logger: () => undefined,
    });
    const httpServer = await runtime.listen(0);
    const port = (httpServer.address() as AddressInfo).port;
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
    });
    const client = new Client({ name: "real-ppid-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      await client.ping();
      const tools = (await client.listTools()).tools;
      expect(tools).toHaveLength(8);
    } finally {
      await client.close();
      await runtime.close();
    }
  }, 15_000);

  it("executes the PPID request and objection flow through HTTP", async () => {
    const ppidClient = new PpidClient({
      baseUrl: realApi.baseUrl,
      token: realApi.token,
      contracts,
    });
    const runtime = createPpidMcpRuntime({
      createServer: async () => createPpidMcpServer(ppidClient, contracts),
      readiness: () => ppidClient.ready(new AbortController().signal),
      accessTokens: [mcpToken],
      rateLimitPerMinute: 1000,
      allowedOrigins: [],
      logger: () => undefined,
    });
    const httpServer = await runtime.listen(0);
    const port = (httpServer.address() as AddressInfo).port;
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
    });
    const client = new Client({ name: "real-ppid-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      await client.ping();

      const allTexts: string[] = [];
      const createKey = "11111111-1111-4111-8111-111111111111";
      const objectionKey = "22222222-2222-4222-8222-222222222222";
      const ktpBytes = Buffer.from("%PDF-1.4\nreal PPID integration KTP\n%%EOF");

      const validation = await callTool(client, "ppid.validate_information_request", draft);
      const validationText = JSON.stringify(validation);
      allTexts.push(validationText);
      expect(validation.success).toBe(true);

      await wait(100);

      const created = await callTool(client, "ppid.create_information_request", {
        ...draft,
        idempotency_key: createKey,
        ktp: {
          data: ktpBytes.toString("base64"),
          sha256: createHash("sha256").update(ktpBytes).digest("hex"),
          filename: "ktp.pdf",
          mime_type: "application/pdf",
        },
      });
      const createdText = JSON.stringify(created);
      allTexts.push(createdText);
      expect(created.success).toBe(true);

      const ticketNumber = String(
        (created.data as Record<string, unknown> | undefined)?.ticket_number ?? "",
      );
      expect(ticketNumber).toMatch(/\S/);

      await wait(100);

      const rawLookupResponse = await fetch(
        `${realApi.baseUrl}/integration/v1/information-requests/lookup`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${realApi.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ticket_number: ticketNumber }),
        },
      );
      const rawLookup = await rawLookupResponse.json();

      const lookedUp = await callTool(client, "ppid.lookup_status", {
        ticket_number: ticketNumber,
      });
      const lookedUpText = JSON.stringify(lookedUp);
      allTexts.push(lookedUpText);
      expect(lookedUp.success, JSON.stringify({ lookedUp, rawLookup })).toBe(true);

      await wait(100);

      const reconciled = await callTool(client, "ppid.reconcile_information_request", {
        idempotency_key: createKey,
      });
      const reconciledText = JSON.stringify(reconciled);
      allTexts.push(reconciledText);
      expect(reconciled.success).toBe(true);

      await wait(100);

      const objectionInput = {
        ...objectionDraft,
        nomor_permohonan: ticketNumber,
      };

      const objectionValidation = await callTool(client, "ppid.validate_objection", objectionInput);
      const objectionValidationText = JSON.stringify(objectionValidation);
      allTexts.push(objectionValidationText);
      expect(objectionValidation.success).toBe(true);
      expect((objectionValidation.data as Record<string, unknown> | undefined)?.valid).toBe(true);

      const objection = await callTool(client, "ppid.create_objection", {
        ...objectionInput,
        idempotency_key: objectionKey,
      });
      const objectionText = JSON.stringify(objection);
      allTexts.push(objectionText);
      expect(objection.success).toBe(true);
      expect((objection.data as Record<string, unknown> | undefined)?.status).toBe("submitted");

      const objectionTicketNumber = String(
        (objection.data as Record<string, unknown> | undefined)?.ticket_number ?? "",
      );
      expect(objectionTicketNumber).toMatch(/^\d{3}\/KBR\/[IVXLCDM]+\/\d{4}$/);

      const objectionLookup = await callTool(client, "ppid.lookup_status", {
        ticket_number: objectionTicketNumber,
      });
      const objectionLookupText = JSON.stringify(objectionLookup);
      allTexts.push(objectionLookupText);
      expect(objectionLookup.success).toBe(true);
      const objectionPage = objectionLookup.data as { items: Array<Record<string, unknown>> };
      expect(objectionPage.items[0]?.record_type).toBe("objection");
      expect(objectionPage.items[0]?.parent_ticket_number).toBe(ticketNumber);

      await wait(100);

      const searched = await callTool(client, "ppid.search_public_information", {
        page: 1,
        page_size: 10,
        decision: "all",
      });
      const searchedText = JSON.stringify(searched);
      allTexts.push(searchedText);
      expect(searched.success).toBe(true);

      const stats = await callTool(client, "ppid.get_service_statistics", {});
      const statsText = JSON.stringify(stats);
      allTexts.push(statsText);
      expect(stats.success).toBe(true);

      for (const text of allTexts) {
        expect(text).not.toContain(draft.nik);
        expect(text).not.toContain(draft.alamat);
        expect(text).not.toContain(draft.email);
        expect(text).not.toContain(draft.no_telpon);
        expect(text).not.toContain(realApi.token);
      }
    } finally {
      await client.close();
      await runtime.close();
    }
  }, 30_000);
});
