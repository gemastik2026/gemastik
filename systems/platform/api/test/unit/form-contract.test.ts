import { describe, expect, it } from "vitest";
import {
  FORM_META,
  formDefinitionForTool,
  readFormContract,
  readFormUiResource,
} from "../../src/conversations/agent/form-contract";
import type { ReviewMetadata } from "../../src/conversations/agent/service-contract";

const review: ReviewMetadata = {
  schemaVersion: 1,
  serviceName: "Permohonan informasi",
  action: "Kirim permohonan",
  consequence: "PPID mencatat permohonan.",
  draftShape: "flat",
  fields: [
    { path: "nama_lengkap", label: "Nama lengkap" },
    { path: "nik", label: "NIK" },
    { path: "cara_memperoleh", label: "Cara memperoleh" },
    { path: "rincian_informasi", label: "Rincian informasi" },
  ],
  documents: [{ fieldKey: "ktp", label: "Identitas pemohon", required: true }],
  expiresInSeconds: 1_800,
};

const schema = {
  type: "object",
  properties: {
    nama_lengkap: { type: "string", maxLength: 255 },
    nik: { type: "string", pattern: "^\\d{16}$" },
    cara_memperoleh: { type: "string", enum: ["melihat_membaca", "salinan"] },
    rincian_informasi: { type: "string", maxLength: 20_000 },
    idempotency_key: { type: "string" },
    ktp: { type: "string" },
    tor: {
      type: "object",
      properties: {
        data: { type: "string" },
        sha256: { type: "string" },
        filename: { type: "string" },
        mime_type: { type: "string" },
      },
      required: ["data", "sha256", "filename", "mime_type"],
    },
  },
  required: ["nama_lengkap", "nik", "cara_memperoleh", "rincian_informasi", "ktp"],
};

const metadata = {
  [FORM_META]: {
    schemaVersion: 1,
    aiHelp: true,
    groups: [
      { id: "identitas", label: "Identitas pemohon" },
      { id: "informasi", label: "Detail informasi" },
      { id: "dokumen", label: "Dokumen" },
    ],
    fields: [
      {
        path: "nama_lengkap",
        group: "identitas",
        control: "text",
        secret: true,
        aiHelp: ["explain"],
      },
      {
        path: "nik",
        group: "identitas",
        hint: "16 digit",
        unknownHint: "ignored",
      },
      {
        path: "cara_memperoleh",
        group: "informasi",
        control: "select",
      },
      {
        path: "rincian_informasi",
        group: "informasi",
        control: "textarea",
      },
      { path: "field_yang_tidak_ada", group: "informasi" },
    ],
    documents: [{ fieldKey: "ktp", group: "dokumen", aiRead: false }],
  },
};

describe("gov.gemastik/form contract", () => {
  it("sanitizes unknown hints instead of rejecting a newer server", () => {
    const contract = readFormContract(metadata);
    expect(contract).not.toBeNull();
    expect(contract?.fields.map((field) => field.path)).toEqual([
      "nama_lengkap",
      "nik",
      "cara_memperoleh",
      "rincian_informasi",
      "field_yang_tidak_ada",
    ]);
    expect(contract?.fields[1]?.hint).toBe("16 digit");
    expect(contract?.aiHelp).toBe(true);
  });

  it("defaults aiWritable to true and honors an institution opt-out", () => {
    const legacy = readFormContract({
      [FORM_META]: {
        schemaVersion: 1,
        fields: [{ path: "nama_lengkap" }],
      },
    });
    expect(legacy?.fields[0]?.aiWritable).toBeNull();
    const definition = formDefinitionForTool({
      toolName: "ppid.create_information_request",
      inputSchema: {
        type: "object",
        properties: { nama_lengkap: { type: "string", maxLength: 255 } },
        required: ["nama_lengkap"],
      },
      documentPolicy: {},
      review: { ...review, documents: [] },
      contract: legacy,
      uiResource: null,
    });
    expect(definition?.fields[0]?.aiWritable).toBe(true);

    const optOut = readFormContract({
      [FORM_META]: {
        schemaVersion: 1,
        fields: [
          { path: "nama_lengkap", aiWritable: false },
          { path: "nik", aiWritable: true },
          { path: "cara_memperoleh" },
          { path: "rincian_informasi" },
        ],
      },
    });
    const opted = formDefinitionForTool({
      toolName: "ppid.create_information_request",
      inputSchema: schema,
      documentPolicy: {
        ktp: { required: true, format: ["pdf"], maxBytes: 1_024 },
        tor: { required: false, format: ["pdf"], maxBytes: 1_024 },
      },
      review,
      contract: optOut,
      uiResource: null,
    });
    expect(opted?.fields.find((field) => field.path === "nama_lengkap")?.aiWritable).toBe(false);    // A missing attribute still defaults to writable for old drafts/metadata.
    expect(opted?.fields.find((field) => field.path === "nik")?.aiWritable).toBe(true);
    expect(opted?.fields.find((field) => field.path === "nik")?.readOnly).toBe(false);
  });

  it("maps a boolean schema to a checkbox control", () => {
    const contract = readFormContract({
      [FORM_META]: {
        schemaVersion: 1,
        fields: [{ path: "setuju", label: "Setuju" }],
      },
    });
    const definition = formDefinitionForTool({
      toolName: "lain.create",
      inputSchema: {
        type: "object",
        properties: { setuju: { type: "boolean" } },
        required: ["setuju"],
      },
      documentPolicy: {},
      review: { ...review, fields: [], documents: [] },
      contract,
      uiResource: null,
    });
    expect(definition?.fields[0]?.control).toBe("checkbox");
  });

  it("returns null for a contract without version 1", () => {
    expect(readFormContract({ [FORM_META]: { schemaVersion: 2 } })).toBeNull();
  });

  it("accepts the standard MCP Apps ui.resourceUri metadata", () => {
    expect(
      readFormUiResource({
        ui: { resourceUri: "ui://ppid/permohonan-informasi.html" },
      }),
    ).toBe("ui://ppid/permohonan-informasi.html");
    expect(
      readFormUiResource({
        "gov.gemastik/formUiResource": "ui://ppid/other.html",
      }),
    ).toBe("ui://ppid/other.html");
    expect(readFormUiResource({ ui: { resourceUri: "https://evil.test" } })).toBeNull();
  });

  it("maps fields to schema types, labels, options, and documents", () => {
    const contract = readFormContract(metadata);
    const definition = formDefinitionForTool({
      toolName: "ppid.create_information_request",
      inputSchema: schema,
      documentPolicy: {
        ktp: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
        tor: { required: false, format: ["pdf", "docx"], maxBytes: 10_485_760 },
      },
      review,
      contract,
      uiResource: "ui://ppid/permohonan-informasi.html",
    });
    expect(definition).not.toBeNull();
    expect(definition?.fields.map((field) => field.path)).toEqual([
      "nama_lengkap",
      "nik",
      "cara_memperoleh",
      "rincian_informasi",
    ]);
    const nama = definition?.fields.find((field) => field.path === "nama_lengkap");
    expect(nama).toMatchObject({
      label: "Nama lengkap",
      group: "identitas",
      required: true,
      control: "text",
      secret: true,
      maxLength: 255,
    });
    const cara = definition?.fields.find((field) => field.path === "cara_memperoleh");
    expect(cara?.control).toBe("select");
    expect(cara?.options.map((option) => option.value)).toEqual(["melihat_membaca", "salinan"]);
    expect(definition?.documents[0]).toEqual({
      fieldKey: "ktp",
      label: "Identitas pemohon",
      group: "dokumen",
      required: true,
      formats: ["pdf", "jpeg", "png"],
      maxBytes: 5_242_880,
      hint: null,
      aiRead: false,
    });
    expect(definition?.documents.map((document) => document.fieldKey)).toEqual(["ktp", "tor"]);
    expect(definition?.uiResource).toBe("ui://ppid/permohonan-informasi.html");
  });

  it("keeps the chat flow when a required field cannot be mapped", () => {
    const contract = readFormContract({
      [FORM_META]: {
        schemaVersion: 1,
        fields: [{ path: "nama_lengkap" }],
      },
    });
    const definition = formDefinitionForTool({
      toolName: "ppid.create_information_request",
      inputSchema: schema,
      documentPolicy: {},
      review,
      contract,
      uiResource: null,
    });
    expect(definition).toBeNull();
  });

  it("maps payload_documents fields under payload", () => {
    const contract = readFormContract({
      [FORM_META]: {
        schemaVersion: 1,
        fields: [{ path: "nama_lengkap" }, { path: "nik" }],
      },
    });
    const nestedSchema = {
      type: "object",
      properties: {
        payload: {
          type: "object",
          properties: {
            nama_lengkap: { type: "string" },
            nik: { type: "string" },
          },
          required: ["nama_lengkap"],
        },
      },
      required: ["payload"],
    };
    const definition = formDefinitionForTool({
      toolName: "lain.create",
      inputSchema: nestedSchema,
      documentPolicy: {},
      review: { ...review, draftShape: "payload_documents", fields: [], documents: [] },
      contract,
      uiResource: null,
    });
    expect(definition?.fields.map((field) => field.path)).toEqual(["nama_lengkap", "nik"]);
    expect(definition?.fields[0]?.required).toBe(true);
    expect(definition?.fields[1]?.required).toBe(false);
  });
});
