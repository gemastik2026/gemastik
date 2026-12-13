import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createHash } from "node:crypto";
import { Client as PgClient } from "pg";

const enabled = process.env.PPID_REAL_API_TEST === "1";
const mcpUrl = process.env.PPID_REAL_MCP_URL ?? "";
const mcpToken = process.env.PPID_REAL_MCP_ACCESS_TOKEN ?? "";
const databaseUrl = process.env.PPID_REAL_DATABASE_URL ?? "";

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

describe.skipIf(!enabled)("real PPID NestJS stack", () => {
  let client: Client;
  let pg: PgClient;

  beforeAll(async () => {
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
    });
    client = new Client({ name: "real-ppid-test", version: "1.0.0" });
    await client.connect(transport);
    pg = new PgClient({ connectionString: databaseUrl });
    await pg.connect();
  });

  afterAll(async () => {
    await client?.close();
    await pg?.end();
  });

  it("discovers the twelve MCP v2 tools over HTTP with bearer auth", async () => {
    await client.ping();
    const tools = (await client.listTools()).tools;
    expect(tools).toHaveLength(12);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "ppid.create_information_request",
      "ppid.create_objection",
      "ppid.get_service_statistics",
      "ppid.lookup_status",
      "ppid.open_information_form",
      "ppid.open_objection_form",
      "ppid.open_public_information",
      "ppid.open_status",
      "ppid.reconcile_information_request",
      "ppid.search_public_information",
      "ppid.validate_information_request",
      "ppid.validate_objection",
    ]);
  });

  it("executes a full request and objection flow down to PostgreSQL", async () => {
    const allTexts: string[] = [];
    const createKey = "11111111-1111-4111-8111-111111111111";
    const objectionKey = "22222222-2222-4222-8222-222222222222";
    const ktpBytes = Buffer.from("%PDF-1.4\nreal PPID integration KTP\n%%EOF");

    const validation = await callTool(client, "ppid.validate_information_request", draft);
    allTexts.push(JSON.stringify(validation));
    expect(validation.success).toBe(true);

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
    allTexts.push(JSON.stringify(created));
    expect(created.success).toBe(true);
    const ticketNumber = String(
      (created.data as Record<string, unknown> | undefined)?.ticket_number ?? "",
    );
    expect(ticketNumber).toMatch(/^\d{3}\/PPID\/[IVXLCDM]+\/\d{4}$/);

    const lookedUp = await callTool(client, "ppid.lookup_status", { ticket_number: ticketNumber });
    allTexts.push(JSON.stringify(lookedUp));
    expect(lookedUp.success).toBe(true);
    expect(
      (lookedUp.data as { items: Array<{ ticket_number: string }> }).items[0].ticket_number,
    ).toBe(ticketNumber);

    const reconciled = await callTool(client, "ppid.reconcile_information_request", {
      idempotency_key: createKey,
    });
    allTexts.push(JSON.stringify(reconciled));
    expect(reconciled.success).toBe(true);

    const objectionInput = { ...objectionDraft, nomor_permohonan: ticketNumber };
    const objectionValidation = await callTool(client, "ppid.validate_objection", objectionInput);
    allTexts.push(JSON.stringify(objectionValidation));
    expect((objectionValidation.data as { valid: boolean }).valid).toBe(true);

    const objection = await callTool(client, "ppid.create_objection", {
      ...objectionInput,
      idempotency_key: objectionKey,
    });
    allTexts.push(JSON.stringify(objection));
    expect(objection.success).toBe(true);
    expect((objection.data as { status: string }).status).toBe("submitted");
    const objectionTicketNumber = String(
      (objection.data as Record<string, unknown> | undefined)?.ticket_number ?? "",
    );
    expect(objectionTicketNumber).toMatch(/^\d{3}\/KBR\/[IVXLCDM]+\/\d{4}$/);

    const objectionLookup = await callTool(client, "ppid.lookup_status", {
      ticket_number: objectionTicketNumber,
    });
    allTexts.push(JSON.stringify(objectionLookup));
    expect(objectionLookup.success).toBe(true);
    const objectionPage = objectionLookup.data as {
      items: Array<Record<string, unknown>>;
      server_now?: string;
    };
    expect(objectionPage.items[0]?.record_type).toBe("objection");
    expect(objectionPage.items[0]?.parent_ticket_number).toBe(ticketNumber);
    expect(objectionPage.items[0]?.first_responded_at).toBeNull();
    expect(objectionPage.server_now).toBeTruthy();

    const searched = await callTool(client, "ppid.search_public_information", {
      page: 1,
      page_size: 10,
      decision: "all",
    });
    allTexts.push(JSON.stringify(searched));
    expect(searched.success).toBe(true);

    const stats = await callTool(client, "ppid.get_service_statistics", {});
    allTexts.push(JSON.stringify(stats));
    expect(stats.success).toBe(true);
    const statisticsData = stats.data as {
      information_requests: { in_progress: number };
      objections: { in_progress: number };
    };
    expect(statisticsData.information_requests.in_progress).toBeTypeOf("number");
    expect(statisticsData.objections.in_progress).toBeTypeOf("number");

    for (const text of allTexts) {
      expect(text).not.toContain(draft.nik);
      expect(text).not.toContain(draft.alamat);
      expect(text).not.toContain(draft.email);
      expect(text).not.toContain(draft.no_telpon);
      expect(text).not.toContain(mcpToken);
    }

    const requests = await pg.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.permohonan_informasi",
    );
    expect(Number(requests.rows[0].count)).toBeGreaterThanOrEqual(1);
    const objections = await pg.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.keberatan_informasi",
    );
    expect(Number(objections.rows[0].count)).toBeGreaterThanOrEqual(1);
    const ledgers = await pg.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ppid.integration_idempotency",
    );
    expect(Number(ledgers.rows[0].count)).toBeGreaterThanOrEqual(2);

    const stored = await pg.query<{ ticket_number: string }>(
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
