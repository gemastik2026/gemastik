import { describe, expect, it } from "vitest";
import {
  extractOrderedMutationArguments,
  looksLikeOrderedFieldInput,
} from "@/lib/gov-agent/ordered-field-extraction";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  const fields = [
    ["nama_lengkap", "Nama Lengkap"],
    ["nik", "NIK"],
    ["alamat", "Alamat"],
    ["pekerjaan", "Pekerjaan"],
    ["no_telpon", "Nomor Telepon"],
    ["email", "Email"],
    ["rincian_informasi", "Rincian Informasi"],
    ["tujuan_penggunaan", "Tujuan Penggunaan"],
    ["cara_memperoleh", "Cara Memperoleh"],
    ["cara_mendapatkan_salinan", "Cara Mendapatkan Salinan"],
  ].map(([fieldKey, label], index) => ({
    id: `field-${index}`,
    fieldKey,
    label,
    fieldType: (fieldKey.startsWith("cara_") ? "select" : "text") as "select" | "text",
    required: true,
    sortOrder: index + 1,
    validation: fieldKey === "cara_memperoleh"
      ? { options: ["melihat_membaca", "mendengarkan", "salinan"] }
      : fieldKey === "cara_mendapatkan_salinan"
        ? { options: ["ambil_langsung", "email", "pos", "kurir"] }
        : {},
  }));

  return {
    institutionId: "inst-1", agentId: "agent-1", agentLockVersion: 1,
    name: "Agen PPID", description: "", instructions: "", fallbackMessage: "",
    accessPolicies: [], documentPolicies: [],
    skills: [{
      id: "skill-1", name: "Permohonan Informasi", description: "", instructions: "",
      fields, packageRevisionId: "revision-1",
    }],
    knowledge: [],
    tools: [{
      id: "tool-1", ownerScope: "institution", connectionId: "connection-1",
      name: "ppid.create_information_request",
      runtimeName: "ppid/ppid.create_information_request",
      description: "", mutation: true, requiresConfirmation: true,
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(fields.map((field) => [field.fieldKey, { type: "string" }])),
      },
      documentPolicies: [], available: true, unavailableReason: null, accessPolicy: null,
    }, {
      id: "tool-2", ownerScope: "institution", connectionId: "connection-2",
      name: "ppid.create_information_request",
      runtimeName: "ppid/ppid.create_information_request",
      description: "", mutation: true, requiresConfirmation: true,
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(fields.map((field) => [field.fieldKey, { type: "string" }])),
      },
      documentPolicies: [], available: true, unavailableReason: null, accessPolicy: null,
    }],
    mcpEndpoints: [],
  };
}

describe("ordered field extraction", () => {
  it("maps a numbered citizen response to the published field order", () => {
    const result = extractOrderedMutationArguments(live(), [
      "1. Budi Uji 2. 3201234567890001 3. Jalan Uji Nomor 1, Bojonegoro",
      "4. Pemilik Usaha Mikro 5. 081234567890 6. budi.uji@example.com",
      "7. Daftar regulasi perizinan usaha mikro 8. Verifikasi untuk membuka usaha",
      "9. membaca 10. email",
    ].join(" "));

    expect(result).toEqual({
      operation: "ppid/ppid.create_information_request",
      arguments: {
        nama_lengkap: "Budi Uji",
        nik: "3201234567890001",
        alamat: "Jalan Uji Nomor 1, Bojonegoro",
        pekerjaan: "Pemilik Usaha Mikro",
        no_telpon: "081234567890",
        email: "budi.uji@example.com",
        rincian_informasi: "Daftar regulasi perizinan usaha mikro",
        tujuan_penggunaan: "Verifikasi untuk membuka usaha",
        cara_memperoleh: "membaca",
        cara_mendapatkan_salinan: "email",
      },
    });
  });

  it("recognizes ordered form input without routing it to knowledge search", () => {
    expect(looksLikeOrderedFieldInput("1. Nama 2. 3201234567890001 3. Alamat")).toBe(true);
    expect(looksLikeOrderedFieldInput("Saya ingin tahu apa syaratnya?")).toBe(false);
  });
});
