import { describe, expect, it } from "vitest";
import {
  openingServiceTokenEvents,
  renderOpeningServiceRequirements,
  resolveOpeningService,
} from "@/lib/gov-agent/service-requirements";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  const skill: LiveGovAgent["skills"][number] = {
    id: "information-skill",
    name: "Permohonan Informasi Publik",
    description: "Memandu permohonan informasi publik.",
    instructions: "",
    fields: [
      { id: "name", fieldKey: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true, sortOrder: 1, validation: {} },
      { id: "email", fieldKey: "email", label: "Email", fieldType: "email", required: true, sortOrder: 2, validation: {} },
      { id: "details", fieldKey: "rincian_informasi", label: "Rincian Informasi", fieldType: "textarea", required: true, sortOrder: 3, validation: {} },
      { id: "purpose", fieldKey: "tujuan_penggunaan", label: "Tujuan Penggunaan", fieldType: "textarea", required: true, sortOrder: 4, validation: {} },
      {
        id: "method",
        fieldKey: "cara_memperoleh",
        label: "Cara Memperoleh",
        fieldType: "select",
        required: true,
        sortOrder: 5,
        validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] },
      },
    ],
    runtimeMetadata: { submissionTool: "ppid.create_information_request" },
    packageRevisionId: "revision-1",
  };

  return {
    institutionId: "institution-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Agen Bojonegoro",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: [skill],
    knowledge: [],
    tools: [{
      id: "create-information-request",
      ownerScope: "institution",
      connectionId: "connection-1",
      name: "ppid.create_information_request",
      runtimeName: "ppid/ppid.create_information_request",
      description: "",
      inputSchema: { type: "object" },
      mutation: true,
      requiresConfirmation: true,
      accessPolicy: null,
      documentPolicies: [{
        operation: "ppid/ppid.create_information_request",
        documentFields: [
          {
            fieldKey: "ktp",
            label: "ktp",
            required: true,
            minFiles: 1,
            maxFiles: 1,
            allowedMimeTypes: ["application/pdf", "image/jpeg", "image/png"],
            maxBytesPerFile: 5 * 1024 * 1024,
            maxTotalBytes: 5 * 1024 * 1024,
            uploadMode: "direct",
            adapterPolicyRef: null,
          },
          {
            fieldKey: "tor",
            label: "tor",
            required: false,
            minFiles: 0,
            maxFiles: 1,
            allowedMimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
            maxBytesPerFile: 10 * 1024 * 1024,
            maxTotalBytes: 10 * 1024 * 1024,
            uploadMode: "direct",
            adapterPolicyRef: null,
          },
        ],
      }],
      available: true,
      unavailableReason: null,
    }],
    mcpEndpoints: [],
  };
}

describe("deterministic service opening requirements", () => {
  it("resolves an explicit information-request workflow from the live skill catalog", () => {
    const service = resolveOpeningService(
      live(),
      "Saya ingin mengajukan permohonan informasi publik tentang proyek jalan.",
    );

    expect(service?.name).toBe("Permohonan Informasi Publik");
  });

  it("does not confuse an objection request with the information-request skill", () => {
    const configured = live();
    const objectionSkill = {
      ...configured.skills[0]!,
      id: "objection-skill",
      name: "Pengajuan Keberatan",
      runtimeMetadata: { submissionTool: "ppid.create_objection" },
    };
    const service = resolveOpeningService(
      { ...configured, skills: [configured.skills[0]!, objectionSkill] },
      "Saya ingin mengajukan keberatan karena permohonan belum ditanggapi.",
    );

    expect(service?.name).toBe("Pengajuan Keberatan");
  });

  it("does not open a submission workflow for a how-to question", () => {
    expect(resolveOpeningService(
      live(),
      "Bagaimana cara mengajukan permohonan informasi publik?",
    )).toBeNull();
  });

  it("renders required fields and document policy without model paraphrasing", () => {
    const content = renderOpeningServiceRequirements(live(), live().skills[0]!);

    expect(content).toContain("Nama Lengkap *");
    expect(content).toContain("Email *");
    expect(content).toContain("Rincian Informasi *");
    expect(content).toContain("Tujuan Penggunaan *");
    expect(content).toContain("KTP (*)");
    expect(content).toContain("format PDF, JPEG, PNG");
    expect(content).toContain("TOR (opsional): 1 berkas, format DOCX, maksimal 10 MB.");
    expect(content).toContain("TOR/Kerangka Acuan Kerja menjadi wajib jika tujuan penggunaan termasuk");
    expect(content).toContain("Dokumen:\n\n- KTP (*)");
    expect(content).toContain("Data formulir:\n\n- Nama Lengkap *");
    expect(content).not.toContain("TOR (*)");
    expect(content).not.toContain("fieldKey");
    expect(content).not.toContain("application/vnd.openxmlformats");
  });

  it("splits deterministic text into valid-sized token events", () => {
    const events = openingServiceTokenEvents("a".repeat(4_001));

    expect(events).toHaveLength(3);
    expect(events.every((event) => event.type === "token" && event.delta.length <= 2_000)).toBe(true);
    expect(events.map((event) => event.delta).join("")).toHaveLength(4_001);
  });
});
