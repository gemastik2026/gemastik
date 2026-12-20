import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createHash } from "node:crypto";
import { Client as PgClient } from "pg";
import { z } from "zod";

const enabled = process.env["PPID_REAL_API_TEST"] === "1";
const mcpUrl = process.env["PPID_REAL_MCP_URL"] ?? "";
const mcpToken = process.env["PPID_REAL_MCP_ACCESS_TOKEN"] ?? "";
const databaseUrl = process.env["PPID_REAL_DATABASE_URL"] ?? "";

const draft = {
  nama_lengkap: "Test User PPID",
  nik: "1234567890123456",
  alamat: "Jl. Merdeka No. 123 Jakarta Pusat",
  pekerjaan: "Pegawai Swasta",
  no_telpon: "081234567890",
  email: "testuser@example.com",
  rincian_informasi: "Data anggaran tahun 2025",
  tujuan_penggunaan: "Pengujian integrasi otomatis",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};

const objectionDraft = {
  nomor_permohonan: "",
  nama_lengkap: "Test User PPID",
  email: "testuser@example.com",
  alamat: "Jl. Merdeka No. 123 Jakarta Pusat",
  no_telpon: "081234567890",
  jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
  alasan_keberatan:
    "Permohonan informasi tidak ditanggapi dalam batas waktu yang ditentukan oleh peraturan.",
  kasus_posisi:
    "Saya mengajukan permohonan informasi pada bulan Januari 2025 dan belum mendapat tanggapan hingga saat pengujian ini dilakukan.",
};

const toolEnvelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    })
    .optional(),
});

const callToolResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    }),
  ),
});

async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args });
  const content = callToolResponseSchema.parse(response).content;
  const text = content.find((item) => item.type === "text")?.text;
  if (!text) throw new Error(`Tool ${name} returned no text envelope`);
  return toolEnvelopeSchema.parse(JSON.parse(text));
}

describe.skipIf(!enabled)("real PPID NestJS stack", () => {
  let client: Client | undefined;
  let pg: PgClient | undefined;

  beforeAll(async () => {
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
    });
    const mcpClient = new Client({ name: "real-ppid-test", version: "1.0.0" });
    await mcpClient.connect(transport);
    client = mcpClient;
    const database = new PgClient({ connectionString: databaseUrl });
    await database.connect();
    pg = database;
  });

  afterAll(async () => {
    if (client) await client.close();
    if (pg) await pg.end();
  });

  it("discovers the nine MCP v2 tools over HTTP with bearer auth", async () => {
    const activeClient = requiredValue(client);
    await activeClient.ping();
    const tools = (await activeClient.listTools()).tools;
    expect(tools).toHaveLength(9);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "ppid.create_information_request",
      "ppid.create_objection",
      "ppid.lookup_status",
      "ppid.open_information_form",
      "ppid.open_objection_form",
      "ppid.open_status",
      "ppid.reconcile_information_request",
      "ppid.validate_information_request",
      "ppid.validate_objection",
    ]);
  });

  it("executes a full request and objection flow down to PostgreSQL", async () => {
    const activeClient = requiredValue(client);
    const database = requiredValue(pg);
    const allTexts: string[] = [];
    const createKey = "11111111-1111-4111-8111-111111111111";
    const objectionKey = "22222222-2222-4222-8222-222222222222";
    const ktpBytes = Buffer.from("%PDF-1.4\nreal PPID integration KTP\n%%EOF");

    const validation = await callTool(activeClient, "ppid.validate_information_request", draft);
    allTexts.push(JSON.stringify(validation));
    expect(validation.success).toBe(true);

    const created = await callTool(activeClient, "ppid.create_information_request", {
      ...draft,
      idempotency_key: createKey,
      ktp: {
        data: ktpBytes.toString("base64"),
        sha256: createHash("sha256").update(ktpBytes).digest("hex"),
        filename: "ktp.pdf",
        mime_type: "application/pdf",
      },
    });
    allTexts.push(JSON.stringify(created));
    expect(created.success).toBe(true);
    const createdData = z.object({ ticket_number: z.string() }).parse(created.data);
    const ticketNumber = createdData.ticket_number;
    expect(ticketNumber).toMatch(/^\d{3}\/PPID\/[IVXLCDM]+\/\d{4}$/);

    const lookedUp = await callTool(activeClient, "ppid.lookup_status", {
      ticket_number: ticketNumber,
    });
    allTexts.push(JSON.stringify(lookedUp));
    expect(lookedUp.success).toBe(true);
    const lookedUpData = z
      .object({ items: z.array(z.object({ ticket_number: z.string() })) })
      .parse(lookedUp.data);
    expect(requiredValue(lookedUpData.items[0]).ticket_number).toBe(ticketNumber);

    const reconciled = await callTool(activeClient, "ppid.reconcile_information_request", {
      idempotency_key: createKey,
    });
    allTexts.push(JSON.stringify(reconciled));
    expect(reconciled.success).toBe(true);

    const objectionInput = { ...objectionDraft, nomor_permohonan: ticketNumber };
    const objectionValidation = await callTool(
      activeClient,
      "ppid.validate_objection",
      objectionInput,
    );
    allTexts.push(JSON.stringify(objectionValidation));
    const objectionValidationData = z
      .object({ valid: z.boolean() })
      .parse(objectionValidation.data);
    expect(objectionValidationData.valid).toBe(true);

    const objection = await callTool(activeClient, "ppid.create_objection", {
      ...objectionInput,
      idempotency_key: objectionKey,
    });
    allTexts.push(JSON.stringify(objection));
    expect(objection.success).toBe(true);
    const objectionData = z
      .object({ status: z.string(), ticket_number: z.string() })
      .parse(objection.data);
    expect(objectionData.status).toBe("submitted");
    const objectionTicketNumber = objectionData.ticket_number;
    expect(objectionTicketNumber).toMatch(/^\d{3}\/KBR\/[IVXLCDM]+\/\d{4}$/);

    const objectionLookup = await callTool(activeClient, "ppid.lookup_status", {
      ticket_number: objectionTicketNumber,
    });
    allTexts.push(JSON.stringify(objectionLookup));
    expect(objectionLookup.success).toBe(true);
    const objectionPage = z
      .object({
        items: z.array(z.record(z.string(), z.unknown())),
        server_now: z.string().optional(),
      })
      .parse(objectionLookup.data);
    expect(objectionPage.items[0]?.["record_type"]).toBe("objection");
    expect(objectionPage.items[0]?.["parent_ticket_number"]).toBe(ticketNumber);
    expect(objectionPage.items[0]?.["first_responded_at"]).toBeNull();
    expect(objectionPage.server_now).toBeTruthy();

    for (const text of allTexts) {
      expect(text).not.toContain(draft.nik);
      expect(text).not.toContain(draft.alamat);
      expect(text).not.toContain(draft.email);
      expect(text).not.toContain(draft.no_telpon);
      expect(text).not.toContain(mcpToken);
    }

    const requests = await database.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.permohonan_informasi",
    );
    expect(Number(requiredValue(requests.rows[0]).count)).toBeGreaterThanOrEqual(1);
    const objections = await database.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.keberatan_informasi",
    );
    expect(Number(requiredValue(objections.rows[0]).count)).toBeGreaterThanOrEqual(1);
    const ledgers = await database.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.integration_idempotency",
    );
    expect(Number(requiredValue(ledgers.rows[0]).count)).toBeGreaterThanOrEqual(2);

    const stored = await database.query<{ ticket_number: string }>(
      "SELECT ticket_number FROM ppid.permohonan_informasi WHERE ticket_number = $1",
      [ticketNumber],
    );
    expect(stored.rows[0]?.ticket_number).toBe(ticketNumber);
  });

  it("keeps health endpoints reachable", async () => {
    const origin = new URL(mcpUrl).origin;
    const health = await fetch(`${origin}/healthz`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: "ok" });
    const ready = await fetch(`${origin}/readyz`);
    expect(ready.status).toBe(200);
    await expect(ready.json()).resolves.toEqual({ status: "ready" });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
