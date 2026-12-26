import { describe, expect, it } from "vitest";
import {
  buildAppMetadata,
  buildDocumentPolicy,
  buildFormMetadata,
  buildPayloadSchema,
  FORM_META,
} from "../src/contract.js";

const fields = [
  {
    key: "full_name",
    label: "Nama lengkap",
    type: "text",
    required: true,
  },
  {
    key: "nik",
    label: "NIK",
    type: "text",
    required: true,
    pattern: "^[0-9]{16}$",
    secret: true,
  },
  {
    key: "reason",
    label: "Keperluan",
    type: "select",
    required: true,
    options: ["new", "lost", "change_data"],
    optionLabels: { new: "KTP baru", lost: "KTP hilang" },
  },
  {
    key: "address",
    label: "Alamat",
    type: "textarea",
    required: false,
  },
];

const documents = [
  {
    fieldKey: "family_card",
    label: "Kartu keluarga",
    required: true,
    format: ["pdf", "jpeg", "png"],
    maxBytes: 5_242_880,
  },
];

describe("shared MCP Apps contract", () => {
  it("generates an explicit payload schema with required, enum and pattern fields", () => {
    const schema = buildPayloadSchema(fields);
    expect(
      schema.safeParse({ full_name: "Ayu", nik: "3515000000000001", reason: "new" }).success,
    ).toBe(true);
    expect(schema.safeParse({ full_name: "Ayu", nik: "123", reason: "new" }).success).toBe(false);
    expect(
      schema.safeParse({ full_name: "Ayu", nik: "3515000000000001", reason: "other" }).success,
    ).toBe(false);
    expect(schema.safeParse({ nik: "3515000000000001", reason: "new" }).success).toBe(false);
  });

  it("keeps NIK as text so leading zeros survive", () => {
    const schema = buildPayloadSchema(fields);
    const parsed = schema.parse({
      full_name: "Ayu",
      nik: "0351500000000001",
      reason: "new",
    });
    expect(parsed["nik"]).toBe("0351500000000001");
  });

  it("builds form metadata from the same fields and documents config", () => {
    const metadata = buildFormMetadata({
      serviceName: "KTP Elektronik",
      action: "Kirim pengajuan",
      fields,
      documents,
    });
    expect(metadata.schemaVersion).toBe(1);
    expect(metadata.fields).toHaveLength(4);
    expect(metadata.fields.find((field) => field.path === "reason")?.options).toEqual([
      { value: "new", label: "KTP baru" },
      { value: "lost", label: "KTP hilang" },
      { value: "change_data", label: "Change Data" },
    ]);
    expect(metadata.fields.find((field) => field.path === "nik")?.secret).toBe(true);
    expect(metadata.documents[0]).toMatchObject({
      fieldKey: "family_card",
      group: "dokumen",
    });
    expect(FORM_META).toBe("gov.gemastik/form");
  });

  it("builds a document policy the platform can enforce", () => {
    expect(buildDocumentPolicy(documents)).toEqual({
      family_card: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
    });
  });

  it("maps a skill to one opener, view and operation set", () => {
    const app = buildAppMetadata({
      view: "form",
      skillUri: "skill://dukcapil/ktp-elektronik/SKILL.md",
      openerTool: "dukcapil.open_e_ktp",
      resourceUri: "ui://dukcapil/e-ktp.html",
      operations: {
        validate: "dukcapil.validate_e_ktp",
        submit: "dukcapil.submit_e_ktp",
        reconcile: "dukcapil.reconcile_e_ktp",
      },
    });
    expect(app).toEqual({
      schemaVersion: 1,
      view: "form",
      skillUri: "skill://dukcapil/ktp-elektronik/SKILL.md",
      openerTool: "dukcapil.open_e_ktp",
      resourceUri: "ui://dukcapil/e-ktp.html",
      operations: {
        validate: "dukcapil.validate_e_ktp",
        submit: "dukcapil.submit_e_ktp",
        reconcile: "dukcapil.reconcile_e_ktp",
      },
    });
  });

  it("defaults omitted operations and does not expose empty app tools", () => {
    const app = buildAppMetadata({
      view: "status",
      skillUri: "skill://ppid/status/SKILL.md",
      openerTool: "ppid.open_status",
      resourceUri: "ui://ppid/status.html",
      appTools: [],
    });
    expect(app.operations).toEqual({});
    expect(app).not.toHaveProperty("appTools");
  });

  it("bounds app tools metadata carried to the host", () => {
    const appTools = Array.from({ length: 22 }, (_, index) => `tool_${String(index)}`);
    const app = buildAppMetadata({
      view: "form",
      skillUri: "skill://ppid/form/SKILL.md",
      openerTool: "ppid.open_form",
      resourceUri: "ui://ppid/form.html",
      appTools,
    });
    expect(app.appTools).toEqual(appTools.slice(0, 20));
  });
});
