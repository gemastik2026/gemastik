import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { createPpidMcpServer } from "../src/ppid/server.js";
import { PpidClient } from "../src/ppid/client.js";
import { createHash } from "node:crypto";
import Ajv2020Module from "ajv/dist/2020";
import addFormats from "ajv-formats";

describe("PPID MCP tool discovery", () => {
  const validDocumentBytes = Buffer.from("%PDF-1.4\ncontract fixture\n%%EOF");
  const validKtp = {
    data: validDocumentBytes.toString("base64"),
    sha256: createHash("sha256").update(validDocumentBytes).digest("hex"),
    filename: "ktp.pdf",
    mime_type: "application/pdf",
  };
  const validInputs: Record<string, Record<string, unknown>> = {
    "ppid.open_information_form": {},
    "ppid.open_objection_form": {},
    "ppid.open_status": {},
    "ppid.validate_information_request": {
      nama_lengkap: "John Doe",
      nik: "1234567890123456",
      alamat: "Jl. Test No. 1",
      pekerjaan: "Engineer",
      no_telpon: "08123456789",
      email: "john@example.com",
      rincian_informasi: "Data publik",
      tujuan_penggunaan: "Penelitian",
      cara_memperoleh: "salinan",
      cara_mendapatkan_salinan: "email",
    },
    "ppid.create_information_request": {
      nama_lengkap: "John Doe",
      nik: "1234567890123456",
      alamat: "Jl. Test No. 1",
      pekerjaan: "Engineer",
      no_telpon: "08123456789",
      email: "john@example.com",
      rincian_informasi: "Data publik",
      tujuan_penggunaan: "Penelitian",
      cara_memperoleh: "salinan",
      cara_mendapatkan_salinan: "email",
      idempotency_key: "550e8400-e29b-41d4-a716-446655440000",
      ktp: validKtp,
    },
    "ppid.create_objection": {
      nomor_permohonan: "PPID-001",
      nama_lengkap: "John Doe",
      email: "john@example.com",
      alamat: "Jl. Test No. 1 Jakarta",
      no_telpon: "081234567890",
      jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
      alasan_keberatan: "Permohonan informasi tidak ditanggapi dalam 10 hari kerja",
      kasus_posisi:
        "Saya mengajukan permohonan informasi pada tanggal 1 Januari 2026 dan belum mendapat tanggapan hingga saat ini",
      idempotency_key: "550e8400-e29b-41d4-a716-446655440000",
    },
    "ppid.validate_objection": {
      nomor_permohonan: "PPID-001",
      nama_lengkap: "John Doe",
      email: "john@example.com",
      alamat: "Jl. Test No. 1 Jakarta",
      no_telpon: "081234567890",
      jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
      alasan_keberatan: "Permohonan informasi tidak ditanggapi dalam 10 hari kerja",
      kasus_posisi:
        "Saya mengajukan permohonan informasi pada tanggal 1 Januari 2026 dan belum mendapat tanggapan hingga saat ini",
    },
    "ppid.lookup_status": { ticket_number: "PPID-001" },
    "ppid.reconcile_information_request": {
      idempotency_key: "550e8400-e29b-41d4-a716-446655440000",
    },
  };

  const invalidInputs: Record<string, Record<string, unknown>> = {
    "ppid.open_information_form": { unexpected: true },
    "ppid.open_objection_form": { unexpected: true },
    "ppid.open_status": { unexpected: true },
    "ppid.validate_information_request": { nik: "123" },
    "ppid.create_information_request": { nik: "123" },
    "ppid.create_objection": { nomor_permohonan: "" },
    "ppid.validate_objection": { nomor_permohonan: "" },
    "ppid.lookup_status": { nik: "123" },
    "ppid.reconcile_information_request": { idempotency_key: "not-a-uuid" },
  };

  it("publishes annotations and input schemas for every tool through tools/list", async () => {
    const server = createPpidMcpServer(
      new PpidClient({ baseUrl: "http://localhost:8000", token: "test-token" }),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "discovery-test", version: "1.0.0" });
    const ajv = new Ajv2020Module({ strict: true, allErrors: true });
    addFormats(ajv);
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(validInputs).sort());
      for (const tool of tools) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: !tool.name.startsWith("ppid.create_"),
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
        const validate = ajv.compile(tool.inputSchema);
        expect(validate(validInputs[tool.name]), tool.name).toBe(true);
        expect(validate(invalidInputs[tool.name]), tool.name).toBe(false);
      }
      const lookupTool = tools.find((tool) => tool.name === "ppid.lookup_status");
      expect(lookupTool?.inputSchema["type"]).toBe("object");
      expect(Object.keys(lookupTool?.inputSchema["properties"] ?? {}).sort()).toEqual([
        "nik",
        "page",
        "page_size",
        "ticket_number",
      ]);
      const validateLookup = ajv.compile(lookupTool?.inputSchema ?? {});
      expect(validateLookup({ ticket_number: "PPID-001" })).toBe(true);
      expect(validateLookup({ nik: "1234567890123456" })).toBe(true);
      expect(validateLookup({ nik: "1234567890123456", page: 2, page_size: 5 })).toBe(true);
      expect(validateLookup({})).toBe(true);
      expect(validateLookup({ ticket_number: "PPID-001", unexpected: true })).toBe(false);
      expect(validateLookup({ ticket_number: "PPID-001", page: 2 })).toBe(true);
      expect(validateLookup({ nik: "123" })).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
