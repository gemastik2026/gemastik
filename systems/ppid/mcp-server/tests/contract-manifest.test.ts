import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { createPpidMcpServer } from "../src/ppid/server.js";
import type { PpidClient } from "../src/ppid/client.js";
import type { PpidContractValidators } from "../src/ppid/contracts.js";
import { vi } from "vitest";
import { createHash } from "node:crypto";
import Ajv2020Module from "ajv/dist/2020";
import addFormats from "ajv-formats";
import type { Ajv as AjvInstance } from "ajv";

function loadContract(): Record<string, unknown> {
  const path = resolve(process.cwd(), "../../../contracts/ppid-mcp-v2.json");
  return JSON.parse(readFileSync(path, "utf-8"));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function* walkObjects(
  root: Record<string, unknown>,
  path: string = "$",
): Generator<{ path: string; obj: Record<string, unknown> }> {
  if (root.type === "object" || "oneOf" in root) {
    yield { path, obj: root };
  }
  for (const [key, value] of Object.entries(root)) {
    if (isObject(value)) {
      yield* walkObjects(value, `${path}.${key}`);
    } else if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (isObject(value[i])) {
          yield* walkObjects(value[i], `${path}.${key}[${i}]`);
        }
      }
    }
  }
}

function mockClient(): PpidClient {
  return {
    validate: vi.fn(),
    create: vi.fn(),
    createWithDocuments: vi.fn(),
    createObjection: vi.fn(),
    lookup: vi.fn(),
    searchPublicInformation: vi.fn(),
    getServiceStatistics: vi.fn(),
    reconcile: vi.fn(),
    ready: vi.fn(),
  } as unknown as PpidClient;
}

function mockContracts(): PpidContractValidators {
  return {
    operationIds: () => [],
    toolNames: () => [],
    assertIntegrationRequest: () => {},
    assertIntegrationResponse: () => {},
    assertMcpOutput: () => {},
  };
}

describe("ppid-mcp-v2 contract manifest", () => {
  const contract = loadContract();

  it("has exactly 12 tool names", () => {
    const tools = contract.tools as Array<{ name: string }>;
    expect(tools).toHaveLength(12);
    const names = tools.map((t) => t.name);
    expect(names).toContain("ppid.open_information_form");
    expect(names).toContain("ppid.validate_information_request");
    expect(names).toContain("ppid.create_information_request");
    expect(names).toContain("ppid.create_objection");
    expect(names).toContain("ppid.validate_objection");
    expect(names).toContain("ppid.lookup_status");
    expect(names).toContain("ppid.search_public_information");
    expect(names).toContain("ppid.get_service_statistics");
    expect(names).toContain("ppid.reconcile_information_request");
  });

  it("has additionalProperties: false on every object in $defs", () => {
    const defs = contract.$defs as Record<string, unknown>;
    for (const [name, schema] of Object.entries(defs)) {
      if (!isObject(schema)) continue;
      for (const { path, obj } of walkObjects(schema, `$defs.${name}`)) {
        if (obj.type === "object" && !obj.oneOf) {
          expect(
            obj.additionalProperties,
            `additionalProperties missing or not false at ${path}`,
          ).toBe(false);
        }
      }
    }
  });

  it("has sensitivity annotations on every tool", () => {
    const tools = contract.tools as Array<{ name: string; annotations?: Record<string, boolean> }>;
    for (const tool of tools) {
      expect(tool.annotations, `annotations missing for ${tool.name}`).toBeDefined();
      expect(tool.annotations!.readOnlyHint).toBeTypeOf("boolean");
      expect(tool.annotations!.destructiveHint).toBeTypeOf("boolean");
      expect(tool.annotations!.idempotentHint).toBeTypeOf("boolean");
      expect(tool.annotations!.openWorldHint).toBeTypeOf("boolean");
    }
  });

  it("has all error codes present", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const errorDef = defs.error as Record<string, unknown>;
    expect(errorDef).toBeDefined();
    const codeEnum = (errorDef.properties as Record<string, unknown>).code as { enum: string[] };
    expect(codeEnum.enum).toEqual(
      expect.arrayContaining([
        "INVALID_INPUT",
        "AUTHENTICATION_FAILED",
        "RATE_LIMITED",
        "IDEMPOTENCY_CONFLICT",
        "NOT_FOUND",
        "TEMPORARY_FAILURE",
        "MUTATION_RESULT_UNKNOWN",
        "RECONCILIATION_INCONSISTENT",
        "UPSTREAM_CONTRACT_INVALID",
      ]),
    );
    expect(codeEnum.enum).toHaveLength(9);
  });

  it("createResult has submitted|duplicate|unknown status enum", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const createResult = defs.createResult as Record<string, unknown>;
    const statusProp = (createResult.properties as Record<string, unknown>).status as {
      enum: string[];
    };
    expect(statusProp.enum).toEqual(expect.arrayContaining(["submitted", "duplicate", "unknown"]));
  });

  it("all envelopes are oneOf success vs error", () => {
    const defs = contract.$defs as Record<string, unknown>;
    const envelopes = [
      "validationEnvelope",
      "createEnvelope",
      "statusEnvelope",
      "publicInformationSearchEnvelope",
      "serviceStatisticsEnvelope",
    ];
    for (const name of envelopes) {
      const env = defs[name] as Record<string, unknown>;
      expect(env.oneOf, `${name} missing oneOf`).toBeDefined();
      expect(env.oneOf).toHaveLength(2);
      const var0 = (env.oneOf as Array<Record<string, unknown>>)[0];
      const var1 = (env.oneOf as Array<Record<string, unknown>>)[1];
      expect((var0.properties as Record<string, unknown>).success).toEqual({ const: true });
      expect((var1.properties as Record<string, unknown>).success).toEqual({ const: false });
    }
  });
});

describe("server-to-manifest metadata alignment", () => {
  const contract = loadContract();
  const validDocumentBytes = Buffer.from("%PDF-1.4\ncontract fixture\n%%EOF");
  const validKtp = {
    data: validDocumentBytes.toString("base64"),
    sha256: createHash("sha256").update(validDocumentBytes).digest("hex"),
    filename: "ktp.pdf",
    mime_type: "application/pdf",
  };
  const manifestTools = (
    contract.tools as Array<{
      name: string;
      annotations: Record<string, boolean>;
      inputSchema: Record<string, unknown>;
    }>
  ).reduce<
    Record<
      string,
      { name: string; annotations: Record<string, boolean>; inputSchema: Record<string, unknown> }
    >
  >((acc, t) => {
    acc[t.name] = t;
    return acc;
  }, {});

  const validInputs: Record<string, Record<string, unknown>> = {
    "ppid.open_information_form": {},
    "ppid.open_objection_form": {},
    "ppid.open_public_information": {},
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
    "ppid.lookup_status": { ticket_number: "PPID-001", nik: "1234567890123456" },
    "ppid.search_public_information": { search: "anggaran", page: 1, page_size: 10 },
    "ppid.get_service_statistics": {},
    "ppid.reconcile_information_request": {
      idempotency_key: "550e8400-e29b-41d4-a716-446655440000",
    },
  };

  const invalidInputs: Record<string, Record<string, unknown>> = {
    "ppid.open_information_form": { unexpected: true },
    "ppid.open_objection_form": { unexpected: true },
    "ppid.open_public_information": { unexpected: true },
    "ppid.open_status": { unexpected: true },
    "ppid.validate_information_request": { nik: "123" },
    "ppid.create_information_request": { nik: "123" },
    "ppid.create_objection": { nomor_permohonan: "" },
    "ppid.validate_objection": { nomor_permohonan: "" },
    "ppid.lookup_status": { nik: "123" },
    "ppid.search_public_information": { page_size: 100 },
    "ppid.get_service_statistics": { unexpected: true },
    "ppid.reconcile_information_request": { idempotency_key: "not-a-uuid" },
  };

  function createAjv(): AjvInstance {
    // SDK 2.x emits draft 2020-12 schemas, so use the Ajv 2020 build.
    const ajv = new Ajv2020Module({ strict: true, allErrors: true });
    addFormats(ajv);
    ajv.addKeyword({ keyword: "transient", schemaType: "boolean" });
    return ajv;
  }

  function registerDefs(ajv: AjvInstance, defs: Record<string, unknown> | undefined): void {
    if (!defs) return;
    for (const [key, schema] of Object.entries(defs)) {
      ajv.addSchema(schema as object, `#/$defs/${key}`);
    }
  }

  let discoveredMap: Record<
    string,
    { name: string; description?: string; inputSchema: Record<string, unknown> }
  > | null = null;

  it("discovers tools and compares metadata with manifest", async () => {
    const client = mockClient();
    const contracts = mockContracts();
    const server = createPpidMcpServer(client, contracts);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "manifest-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const listed = await mcpClient.listTools();
      discoveredMap = {};
      for (const tool of listed.tools) {
        discoveredMap[tool.name] = tool;
      }

      for (const tool of listed.tools) {
        const manifest = manifestTools[tool.name];
        expect(manifest, `Tool ${tool.name} not found in manifest`).toBeDefined();
        expect(tool.annotations).toEqual(manifest.annotations);
      }
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("validates accepted and rejected samples against both discovered and manifest schemas", () => {
    expect(discoveredMap).not.toBeNull();
    const defs = contract.$defs as Record<string, unknown>;

    for (const [name, discovered] of Object.entries(discoveredMap!)) {
      const manifestTool = manifestTools[name];
      const validSample = validInputs[name];
      const invalidSample = invalidInputs[name];
      expect(validSample, `No valid sample for ${name}`).toBeDefined();
      expect(invalidSample, `No invalid sample for ${name}`).toBeDefined();

      const discSchema = discovered.inputSchema;

      const manAjv = createAjv();
      registerDefs(manAjv, defs);
      const manSchema = manifestTool.inputSchema as object;
      const manValidate = manAjv.compile(manSchema);

      expect(manValidate(validSample), `${name}: manifest schema should accept valid input`).toBe(
        true,
      );
      expect(
        manValidate(invalidSample),
        `${name}: manifest schema should reject invalid input`,
      ).toBe(false);

      if (discSchema.type === "object" && (discSchema.required as string[] | undefined)?.length) {
        const discAjv = createAjv();
        const discValidate = discAjv.compile(discSchema as object);
        expect(
          discValidate(validSample),
          `${name}: discovered schema should accept valid input`,
        ).toBe(true);
        expect(
          discValidate(invalidSample),
          `${name}: discovered schema should reject invalid input`,
        ).toBe(false);
      }
    }
  });
});
