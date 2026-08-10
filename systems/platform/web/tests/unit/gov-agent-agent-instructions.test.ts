import { describe, expect, it } from "vitest";
import { compileGovAgentInstructions } from "@/lib/gov-agent/agent-instructions";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(overrides: Partial<LiveGovAgent> = {}): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Agen PPID",
    description: "Layanan informasi publik",
    instructions: "Bersikap ramah dan formal.",
    fallbackMessage: "Maaf, saya tidak dapat membantu dengan hal itu.",
    accessPolicies: [],
    documentPolicies: [],
    skills: [
      {
        id: "s1",
        name: "Permohonan Informasi",
        description: "Ajukan permohonan informasi publik",
        instructions: "Pastikan NIK valid.",
        fields: [
          {
            id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text",
            required: true, sortOrder: 1,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
          {
            id: "f2", fieldKey: "topik", label: "Topik", fieldType: "select",
            required: true, sortOrder: 2,
            validation: { options: ["anggaran", "kepegawaian"] },
          },
        ],
        packageRevisionId: "rev-1",
      },
    ],
    knowledge: [{ sourceId: "src-1", revisionId: "rev-1", documentKey: "doc-1" }],
    tools: [
      {
        id: "t-status", ownerScope: "institution", connectionId: "c1",
        name: "ppid.lookup_status", runtimeName: "ppid/ppid.lookup_status",
        description: "Periksa status permohonan berdasarkan nomor tiket.",
        inputSchema: { properties: { ticket_number: { type: "string" } } },
        mutation: false, requiresConfirmation: false, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
      {
        id: "t1", ownerScope: "institution", connectionId: "c1",
        name: "Submit PPID", runtimeName: "ppid_submit_request", description: "",
        inputSchema: { properties: { nik: { type: "string" }, topik: { type: "string" } } },
        mutation: true, requiresConfirmation: true, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
    ...overrides,
  };
}

describe("compileGovAgentInstructions", () => {
  it("includes persona and citation rules", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toContain("Agen PPID");
    expect(prompt).toContain("Bersikap ramah dan formal.");
    expect(prompt).toContain("knowledge_search");
    expect(prompt).toContain("sitasi");
  });

  it("uses a model-generated no-evidence fallback instead of a deterministic message", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toMatch(/knowledge_search.*bukti/i);
    expect(prompt).toMatch(/jangan.*pengetahuan umum/i);
    expect(prompt).toMatch(/bahasa.*natural/i);
    expect(prompt).not.toContain("jawab persis dengan:");
    expect(prompt).not.toContain(live().fallbackMessage);
  });

  it("renders the skill catalog with field validation and the submit tool name", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toContain("Permohonan Informasi");
    expect(prompt).toContain("submit_ppid_submit_request");
    expect(prompt).toContain("NIK");
    expect(prompt).toContain("^[0-9]{16}$");
    expect(prompt).toContain("anggaran, kepegawaian");
    expect(prompt).toContain("Pastikan NIK valid.");
  });

  it("assigns an overlapping mutation tool to the skill with the strongest schema overlap", () => {
    const base = live();
    const baseSkill = base.skills[0]!;
    const narrowSkill = {
      ...baseSkill,
      id: "narrow-skill",
      name: "Layanan Satu Field",
      fields: [baseSkill.fields[0]!],
    };
    const broadSkill = {
      ...baseSkill,
      id: "broad-skill",
      name: "Layanan Dua Field",
    };
    const prompt = compileGovAgentInstructions(live({ skills: [narrowSkill, broadSkill] }));
    const narrowStart = prompt.indexOf("### Layanan Satu Field");
    const broadStart = prompt.indexOf("### Layanan Dua Field");
    const narrowSection = prompt.slice(narrowStart, broadStart);
    const broadSection = prompt.slice(broadStart);

    expect(narrowSection).not.toContain("submit_ppid_submit_request");
    expect(broadSection).toContain("submit_ppid_submit_request");
  });

  it("instructs conversational field collection before calling the submit tool", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toMatch(/kumpulkan nilai field/i);
    expect(prompt).toMatch(/idempotency_key.*platform/i);
    expect(prompt).toMatch(/jangan.*mengumpulkan.*warga/i);
  });

  it("keeps assistant examples out of official submissions and avoids attachment loops", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toMatch(/data contoh.*tidak boleh.*permohonan resmi/is);
    expect(prompt).toMatch(/minta.*data.*asli.*warga/is);
    expect(prompt).toMatch(/lampiran.*ready.*sudah.*diunggah.*jangan.*unggah ulang/is);
    expect(prompt).toMatch(/jangan.*mengklaim.*berhasil.*tanpa.*hasil tool/is);
  });

  it("lists available read-only tools and requires the status tool for ticket lookups", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toContain("ppid_lookup_status");
    expect(prompt).toMatch(/nomor tiket.*ppid_lookup_status/is);
    expect(prompt).toMatch(/wajib.*memanggil.*sebelum menjawab/is);
  });

  it("includes attachment routing guidance", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toContain("ATTACHMENT ROUTING");
    expect(prompt).toContain("read_turn_attachments");
    expect(prompt).toContain("prepare_mcp_attachments");
    expect(prompt).toContain("Reading does not consume a file");
    expect(prompt).toContain("Preparing creates review metadata only");
    expect(prompt).toContain("Never invent operation names");
    expect(prompt).toContain("contextState");
    expect(prompt).toContain("failed");
    expect(prompt).toContain("unavailable");
    expect(prompt).toContain("Maaf, saya tidak bisa membaca file format tersebut.");
    expect(prompt).toContain("tetap dapat dipersiapkan dan dikirim");
  });

  it("continues from prepared attachments into the submission tool", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toMatch(/setelah.*prepare_mcp_attachments.*berhasil.*submit_/is);
    expect(prompt).toMatch(/jangan.*berhenti.*menunggu|jangan.*membalas.*prosa.*setelah.*prepare/is);
    expect(prompt).toMatch(/panggil submit_.*gerbang.*belum.*persetujuan|submit_.*membuka.*gerbang/is);
  });

  it("treats tool results as completed actions instead of future promises", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toMatch(/baca hasil tool terakhir/i);
    expect(prompt).toMatch(/jangan.*mengatakan.*akan memanggil.*tool.*sudah.*dipanggil/is);
  });

  it("ends with a provider-neutral tool execution discipline", () => {
    const prompt = compileGovAgentInstructions(live());
    const discipline = prompt.lastIndexOf("## DISIPLIN EKSEKUSI TOOL");

    expect(discipline).toBeGreaterThan(prompt.lastIndexOf("## ATTACHMENT ROUTING"));
    expect(prompt.slice(discipline)).toMatch(/aksi tool.*hanya.*tool call/i);
    expect(prompt.slice(discipline)).toMatch(/jangan.*saya akan memanggil.*mohon tunggu/is);
    expect(prompt.slice(discipline)).toMatch(/argumen.*tersedia.*panggil tool.*tanpa prosa/is);
  });

  it("prioritizes the explicit attachment reader for native-image questions", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toMatch(/panggil read_turn_attachments terlebih dahulu lalu analisis gambar/i);
    expect(prompt).toContain("Jangan gunakan knowledge_search sebagai pengganti analisis visual");
    expect(prompt).toContain("Jangan menyatakan informasi tidak dapat diverifikasi");
  });

  it("routes generic image capability questions through the attachment reader", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toMatch(/bisakah.*membaca.*gambar/i);
    expect(prompt).toMatch(/jangan.*disclaimer.*kemampuan/i);
    expect(prompt).toMatch(/read_turn_attachments.*jelaskan.*terlihat/i);
  });

  it("says upload alone does not send a file", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toContain("It does not send bytes");
  });

  it("renders document requirements when an operation has document policies", () => {
    const withDocs = live({
      documentPolicies: [
        {
          operation: "ppid_submit_request",
          documentFields: [
            {
              fieldKey: "ktp", label: "KTP", required: true, minFiles: 1, maxFiles: 2,
              allowedMimeTypes: ["application/pdf"], maxBytesPerFile: 5_000_000,
              maxTotalBytes: 10_000_000, uploadMode: "direct", adapterPolicyRef: null,
            },
            {
              fieldKey: "tor", label: "ToR", required: false, minFiles: 0, maxFiles: 1,
              allowedMimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
              maxBytesPerFile: 5_000_000, maxTotalBytes: 5_000_000,
              uploadMode: "direct", adapterPolicyRef: null,
            },
          ],
        },
      ],
    });
    const prompt = compileGovAgentInstructions(withDocs);
    expect(prompt).toContain("KTP");
    expect(prompt).toContain("application/pdf");
  });

  it("announces configured documents and formats at the start without hard-coded field aliases", () => {
    const withDocs = live({
      documentPolicies: [
        {
          operation: "ppid_submit_request",
          documentFields: [
            {
              fieldKey: "ktp", label: "KTP", required: true, minFiles: 1, maxFiles: 1,
              allowedMimeTypes: ["image/png"], maxBytesPerFile: 5_000_000,
              maxTotalBytes: 5_000_000, uploadMode: "direct", adapterPolicyRef: null,
            },
            {
              fieldKey: "tor", label: "ToR", required: false, minFiles: 0, maxFiles: 1,
              allowedMimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
              maxBytesPerFile: 5_000_000, maxTotalBytes: 5_000_000,
              uploadMode: "direct", adapterPolicyRef: null,
            },
          ],
        },
      ],
    });
    const prompt = compileGovAgentInstructions(withDocs);

    expect(prompt).toMatch(/respons pertama.*pengajuan.*dokumen/is);
    expect(prompt).toMatch(/KTP.*wajib.*ToR.*opsional/is);
    expect(prompt).toMatch(/format kebijakan.*image\/png.*application\/vnd/i);
    expect(prompt).toMatch(/format.*nama.*umum|format.*mudah dipahami|MIME.*format/is);
    expect(prompt).toMatch(/validasi.*MCP|validator.*MCP/is);
    expect(prompt).toMatch(/MCP_VALIDATION_ERROR|umpan balik.*validasi/is);
    expect(prompt).toMatch(/makna.*natural|bahasa natural|ambigu/is);
    expect(prompt).toMatch(/jangan menyamakan prosa.*hasil tool.*validasi/is);
    expect(prompt).not.toContain("membaca` berarti `melihat_membaca");
    expect(prompt).not.toContain("Field Email harus");
  });
});
