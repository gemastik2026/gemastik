import { describe, expect, it } from "vitest";
import { compileGovAgentInstructions } from "@/lib/gov-agent/agent-instructions";
import { createGovSkillRegistry } from "@/lib/gov-agent/skill-runtime";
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
            id: "f1",
            fieldKey: "nik",
            label: "NIK",
            fieldType: "text",
            required: true,
            sortOrder: 1,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
          {
            id: "f2",
            fieldKey: "topik",
            label: "Topik",
            fieldType: "select",
            required: true,
            sortOrder: 2,
            validation: { options: ["anggaran", "kepegawaian"] },
          },
        ],
        runtimeMetadata: {
          serviceCode: "information_request",
          submissionTool: "ppid_submit_request",
        },
        packageRevisionId: "rev-1",
      },
    ],
    knowledge: [{ sourceId: "src-1", revisionId: "rev-1", documentKey: "doc-1" }],
    tools: [
      {
        id: "t-status",
        ownerScope: "institution",
        connectionId: "c1",
        name: "ppid.lookup_status",
        runtimeName: "ppid/ppid.lookup_status",
        description: "Periksa status permohonan berdasarkan nomor tiket.",
        inputSchema: { properties: { ticket_number: { type: "string" } } },
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
      {
        id: "t1",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Submit PPID",
        runtimeName: "ppid_submit_request",
        description: "",
        inputSchema: { properties: { nik: { type: "string" }, topik: { type: "string" } } },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
    ...overrides,
  };
}

describe("compileGovAgentInstructions", () => {
  it("uses metadata-only catalog and active wrappers for progressive disclosure", () => {
    const base = live();
    const registry = createGovSkillRegistry({
      ...base,
      skills: [
        {
          ...base.skills[0],
          name: "pdf-processing",
          description: "Bantu membaca PDF",
          instructions: "RAHASIA-INSTRUKSI",
          resources: [
            {
              path: "references/alur.md",
              mimeType: "text/markdown",
              byteSize: 10,
              checksum: "a".repeat(64),
              isText: true,
            },
          ],
        },
      ],
    });
    const initial = compileGovAgentInstructions(
      {
        ...base,
        skills: [
          {
            ...base.skills[0],
            name: "pdf-processing",
            description: "Bantu membaca PDF",
            instructions: "RAHASIA-INSTRUKSI",
          },
        ],
      },
      registry,
    );
    expect(initial).toContain("<name>pdf-processing</name>");
    expect(initial).toContain("Bantu membaca PDF");
    expect(initial).not.toContain("RAHASIA-INSTRUKSI");
    expect(initial).not.toContain("references/alur.md");
    expect(initial).not.toContain("fieldKey: nik");

    registry.activate("pdf-processing", 3);
    const active = compileGovAgentInstructions(base, registry);
    expect(active).toContain("RAHASIA-INSTRUKSI");
    expect(active).toContain("references/alur.md");
  });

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
    expect(prompt).not.toContain("Jangan memanggil knowledge_search lagi");
    expect(prompt).not.toContain("jawab persis dengan:");
    expect(prompt).not.toContain(live().fallbackMessage);
  });

  it("renders the skill catalog with field validation and the submit tool name", () => {
    const prompt = compileGovAgentInstructions(live());
    expect(prompt).toContain("Permohonan Informasi");
    expect(prompt).toContain("ppid_submit_request");
    expect(prompt).toContain("NIK");
    expect(prompt).toContain("^[0-9]{16}$");
    expect(prompt).toContain("anggaran, kepegawaian");
    expect(prompt).toContain("Pastikan NIK valid.");
    expect(prompt).toMatch(/hasil validator valid.*prepare.*submit_/is);
    expect(prompt).toMatch(/jangan.*ringkasan.*persetujuan.*sendiri/is);
  });

  it("guides the agent to show a complete live form with rules and internal schema", () => {
    const base = live();
    const skill = {
      ...base.skills[0],
      fields: [
        {
          ...base.skills[0].fields[1],
          fieldKey: "delivery_method",
          label: "Delivery Method",
          fieldType: "select" as const,
          sortOrder: 2,
          validation: { options: ["email", "post"] },
        },
        {
          ...base.skills[0].fields[0],
          fieldKey: "full_name",
          label: "Full Name",
          fieldType: "text" as const,
          sortOrder: 1,
          validation: { minLength: 2, maxLength: 100, pattern: "^[A-Za-z ]+$" },
        },
      ],
    };
    const prompt = compileGovAgentInstructions(live({ skills: [skill] }));

    expect(prompt).toMatch(/bantuan.*mengisi|membuat|mengajukan/is);
    expect(prompt).toMatch(/form lengkap|seluruh field/is);
    expect(prompt).toContain("fieldKey: full_name");
    expect(prompt).toContain("- Full Name * (fieldKey: full_name");
    expect(prompt).toContain("tipe: text");
    expect(prompt).toContain("min 2 karakter");
    expect(prompt).toContain("maks 100 karakter");
    expect(prompt).toContain("pola ^[A-Za-z ]+$");
    expect(prompt).toContain("fieldKey: delivery_method");
    expect(prompt).toContain("tipe: select");
    expect(prompt).toContain("pilihan: email, post");
    expect(prompt.indexOf("fieldKey: full_name")).toBeLessThan(
      prompt.indexOf("fieldKey: delivery_method"),
    );
  });

  it("keeps technical schema details internal and guides a citizen-friendly form", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toContain(
      "Gunakan data teknis berikut hanya untuk memahami dan memetakan jawaban warga.",
    );
    expect(prompt).toContain(
      "Saat menampilkan form kepada warga, gunakan bahasa sehari-hari yang mudah dipahami.",
    );
    expect(prompt).toContain("Tampilkan nama isian dan aturan pengisian yang mudah dipahami.");
    expect(prompt).toContain(
      "Jangan menampilkan jenis/tipe isian sebagai kolom atau keterangan kepada warga.",
    );
    expect(prompt).toContain("Gunakan tanda bintang (*) pada nama isian yang wajib diisi.");
    expect(prompt).toContain("Jangan menulis kata wajib atau opsional pada setiap baris.");
    expect(prompt).toContain(
      "Jangan pernah menyalin kata 'wajib' atau 'opsional' dari data internal ke jawaban warga.",
    );
    expect(prompt).toContain(
      "Status hanya boleh ditunjukkan dengan ada atau tidaknya tanda bintang (*); jangan gunakan kata wajib, opsional, tidak wajib, atau label status lain pada baris.",
    );
    expect(prompt).toContain(
      "Jangan menampilkan fieldKey, kode tipe, regex, atau nama internal kepada warga.",
    );
    expect(prompt).toContain("fieldKey: nik");
    expect(prompt).toContain("pola ^[0-9]{16}$");
  });

  it("renders a mutation tool only for the Skill with an explicit submission binding", () => {
    const base = live();
    const baseSkill = base.skills[0];
    const narrowSkill = {
      ...baseSkill,
      id: "narrow-skill",
      name: "Layanan Satu Field",
      fields: [baseSkill.fields[0]],
      runtimeMetadata: undefined,
    };
    const broadSkill = {
      ...baseSkill,
      id: "broad-skill",
      name: "Layanan Dua Field",
      runtimeMetadata: {
        serviceCode: "information_request",
        submissionTool: "ppid_submit_request",
      },
    };
    const prompt = compileGovAgentInstructions(live({ skills: [narrowSkill, broadSkill] }));
    const narrowStart = prompt.indexOf("### Layanan Satu Field");
    const broadStart = prompt.indexOf("### Layanan Dua Field");
    const narrowSection = prompt.slice(narrowStart, broadStart);
    const broadSection = prompt.slice(broadStart);

    expect(narrowSection).not.toContain("ppid_submit_request");
    expect(broadSection).toContain("ppid_submit_request");
  });

  it("scopes requirements, validation, submission, status, and documents to each bound Skill", () => {
    const base = live();
    const birthSkill = {
      ...base.skills[0],
      id: "birth-skill",
      name: "Akta Kelahiran",
      description: "Pengajuan akta kelahiran.",
      runtimeMetadata: {
        serviceCode: "birth_certificate",
        requirementsTool: "dukcapil/dukcapil.get_requirements",
        validationTool: "dukcapil/dukcapil.validate_birth_certificate",
        submissionTool: "dukcapil/dukcapil.submit_birth_certificate",
        statusTool: "dukcapil/dukcapil.get_application_status",
      },
    };
    const researchSkill = {
      ...base.skills[0],
      id: "research-skill",
      name: "Rekomendasi Penelitian",
      description: "Pengajuan rekomendasi penelitian.",
      runtimeMetadata: {
        serviceCode: "research_clearance",
        requirementsTool: "dpmptsp/dpmptsp.get_requirements",
        validationTool: "dpmptsp/dpmptsp.validate_research_clearance",
        submissionTool: "dpmptsp/dpmptsp.submit_research_clearance",
        statusTool: "dpmptsp/dpmptsp.get_application_status",
      },
    };
    const birthSubmit = "dukcapil/dukcapil.submit_birth_certificate";
    const researchSubmit = "dpmptsp/dpmptsp.submit_research_clearance";
    const tools = [
      {
        name: "dukcapil.get_requirements",
        runtimeName: "dukcapil/dukcapil.get_requirements",
        mutation: false,
      },
      {
        name: "dukcapil.validate_birth_certificate",
        runtimeName: "dukcapil/dukcapil.validate_birth_certificate",
        mutation: false,
      },
      { name: "dukcapil.submit_birth_certificate", runtimeName: birthSubmit, mutation: true },
      {
        name: "dukcapil.get_application_status",
        runtimeName: "dukcapil/dukcapil.get_application_status",
        mutation: false,
      },
      {
        name: "dpmptsp.get_requirements",
        runtimeName: "dpmptsp/dpmptsp.get_requirements",
        mutation: false,
      },
      {
        name: "dpmptsp.validate_research_clearance",
        runtimeName: "dpmptsp/dpmptsp.validate_research_clearance",
        mutation: false,
      },
      { name: "dpmptsp.submit_research_clearance", runtimeName: researchSubmit, mutation: true },
      {
        name: "dpmptsp.get_application_status",
        runtimeName: "dpmptsp/dpmptsp.get_application_status",
        mutation: false,
      },
    ].map((tool, index) => ({
      id: `tool-${index}`,
      ownerScope: "institution" as const,
      connectionId: "institution-connection",
      description: tool.name,
      inputSchema: { properties: {} },
      requiresConfirmation: tool.mutation,
      accessPolicy: null,
      documentPolicies: [],
      validationTool: null,
      available: true,
      unavailableReason: null,
      ...tool,
    }));
    const prompt = compileGovAgentInstructions(
      live({
        skills: [birthSkill, researchSkill],
        tools,
        documentPolicies: [
          {
            operation: birthSubmit,
            documentFields: [
              {
                fieldKey: "birth_statement",
                label: "Surat Pernyataan Kelahiran",
                required: true,
                minFiles: 1,
                maxFiles: 1,
                allowedMimeTypes: ["application/pdf"],
                maxBytesPerFile: 5_242_880,
                maxTotalBytes: 5_242_880,
                uploadMode: "direct",
                adapterPolicyRef: null,
              },
            ],
          },
          {
            operation: researchSubmit,
            documentFields: [
              {
                fieldKey: "research_letter",
                label: "Surat pengantar penelitian",
                required: true,
                minFiles: 1,
                maxFiles: 1,
                allowedMimeTypes: ["application/pdf"],
                maxBytesPerFile: 5_242_880,
                maxTotalBytes: 5_242_880,
                uploadMode: "direct",
                adapterPolicyRef: null,
              },
              {
                fieldKey: "proposal",
                label: "Proposal kegiatan",
                required: true,
                minFiles: 1,
                maxFiles: 1,
                allowedMimeTypes: ["application/pdf"],
                maxBytesPerFile: 10_485_760,
                maxTotalBytes: 10_485_760,
                uploadMode: "direct",
                adapterPolicyRef: null,
              },
            ],
          },
        ],
      }),
    );
    const birthStart = prompt.indexOf("### Akta Kelahiran");
    const researchStart = prompt.indexOf("### Rekomendasi Penelitian");
    const birthSection = prompt.slice(birthStart, researchStart);
    const researchSection = prompt.slice(researchStart);

    expect(birthSection).toContain("dukcapil_get_requirements");
    expect(birthSection).toContain("dukcapil_validate_birth_certificate");
    expect(birthSection).toContain("dukcapil_submit_birth_certificate");
    expect(birthSection).toContain("dukcapil_get_application_status");
    expect(birthSection).toContain("Surat Pernyataan Kelahiran");
    expect(birthSection).not.toContain("research_letter");
    expect(birthSection).not.toContain("Proposal kegiatan");
    expect(birthSection).toMatch(/dukcapil_get_requirements.*sebelum.*persyaratan/is);

    expect(researchSection).toContain("dpmptsp_get_requirements");
    expect(researchSection).toContain("dpmptsp_validate_research_clearance");
    expect(researchSection).toContain("dpmptsp_submit_research_clearance");
    expect(researchSection).toContain("dpmptsp_get_application_status");
    expect(researchSection).toContain("Surat pengantar penelitian");
    expect(researchSection).toContain("Proposal kegiatan");
    expect(researchSection).not.toContain("Surat Pernyataan Kelahiran");
    expect(researchSection).toMatch(/jangan.*tool.*persyaratan.*Skill.*lain/is);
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

  it("lists available read-only tools and explains ticket/NIK status lookup", () => {
    const prompt = compileGovAgentInstructions(live());

    expect(prompt).toContain("ppid_lookup_status");
    expect(prompt).toContain("gunakan NIK 16 digit");
    expect(prompt).toContain("ppid_lookup_status");
    expect(prompt).toMatch(/panggil.*status.*sebelum menjawab/is);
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
    expect(prompt).toMatch(
      /jangan.*berhenti.*menunggu|jangan.*membalas.*prosa.*setelah.*prepare/is,
    );
    expect(prompt).toMatch(
      /panggil submit_.*gerbang.*belum.*persetujuan|submit_.*membuka.*gerbang/is,
    );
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
              fieldKey: "ktp",
              label: "KTP",
              required: true,
              minFiles: 1,
              maxFiles: 2,
              allowedMimeTypes: ["application/pdf"],
              maxBytesPerFile: 5_000_000,
              maxTotalBytes: 10_000_000,
              uploadMode: "direct",
              adapterPolicyRef: null,
            },
            {
              fieldKey: "tor",
              label: "ToR",
              required: false,
              minFiles: 0,
              maxFiles: 1,
              allowedMimeTypes: [
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              ],
              maxBytesPerFile: 5_000_000,
              maxTotalBytes: 5_000_000,
              uploadMode: "direct",
              adapterPolicyRef: null,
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
              fieldKey: "ktp",
              label: "KTP",
              required: true,
              minFiles: 1,
              maxFiles: 1,
              allowedMimeTypes: ["image/png"],
              maxBytesPerFile: 5_242_880,
              maxTotalBytes: 5_242_880,
              uploadMode: "direct",
              adapterPolicyRef: null,
            },
            {
              fieldKey: "tor",
              label: "ToR",
              required: false,
              minFiles: 0,
              maxFiles: 1,
              allowedMimeTypes: [
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              ],
              maxBytesPerFile: 10_485_760,
              maxTotalBytes: 10_485_760,
              uploadMode: "direct",
              adapterPolicyRef: null,
            },
          ],
        },
      ],
    });
    const prompt = compileGovAgentInstructions(withDocs);

    expect(prompt).toMatch(/respons pertama.*pengajuan.*dokumen/is);
    expect(prompt).toContain("- KTP * (fieldKey: ktp");
    expect(prompt).toContain("- ToR (fieldKey: tor");
    expect(prompt).toMatch(/KTP.*maksimal 5 MiB/is);
    expect(prompt).toMatch(/ToR.*maksimal 10 MiB/is);
    expect(prompt).toMatch(/format kebijakan.*image\/png.*application\/vnd/i);
    expect(prompt).toMatch(/format.*nama.*umum|format.*mudah dipahami|MIME.*format/is);
    expect(prompt).toContain(
      "Jangan menyebut MIME, policy, fieldKey, atau nama internal kepada warga.",
    );
    expect(prompt).toContain(
      "Sebutkan format file dengan nama yang biasa dikenal warga, sesuai aturan layanan yang sedang berlaku.",
    );
    expect(prompt).toContain("Gunakan tanda bintang (*) pada nama dokumen yang wajib.");
    expect(prompt).toContain("Jangan menulis kata wajib atau opsional pada baris dokumen.");
    expect(prompt).toContain(
      "Untuk daftar dokumen, jangan pernah menulis kata 'wajib' atau 'opsional'; gunakan hanya tanda bintang (*).",
    );
    expect(prompt).toContain(
      "Status dokumen hanya boleh ditunjukkan dengan ada atau tidaknya tanda bintang (*); jangan gunakan kata wajib, opsional, tidak wajib, atau label status lain.",
    );
    expect(prompt).toContain(
      "Jangan melewatkan dokumen tanpa bintang; tetap sebutkan nama, format, dan batas ukurannya.",
    );
    expect(prompt).toMatch(/validasi.*MCP|validator.*MCP/is);
    expect(prompt).toMatch(/MCP_VALIDATION_ERROR|umpan balik.*validasi/is);
    expect(prompt).toMatch(/makna.*natural|bahasa natural|ambigu/is);
    expect(prompt).toMatch(/jangan menyamakan prosa.*hasil tool.*validasi/is);
    expect(prompt).not.toContain("membaca` berarti `melihat_membaca");
    expect(prompt).not.toContain("Field Email harus");
  });

  it("renders active document formats and limits only for the matching operation", () => {
    const base = live();
    const policy = {
      operation: "ppid_submit_request",
      documentFields: [
        {
          fieldKey: "identity_attachment",
          label: "Identity Attachment",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["application/pdf", "image/png"],
          maxBytesPerFile: 5_242_880,
          maxTotalBytes: 5_242_880,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    };
    const requestPrompt = compileGovAgentInstructions(
      live({
        documentPolicies: [policy],
      }),
    );

    const objectionSkill = {
      ...base.skills[0],
      id: "objection-skill",
      name: "Objection Skill",
      fields: [base.skills[0].fields[1]],
    };
    const objectionTool = {
      ...base.tools.find((tool) => tool.mutation)!,
      id: "objection-submit",
      name: "Objection Submit",
      runtimeName: "objection_submit",
      inputSchema: { properties: { topik: { type: "string" } } },
      documentPolicies: [],
    };
    const objectionPrompt = compileGovAgentInstructions(
      live({
        skills: [objectionSkill],
        tools: [objectionTool],
        documentPolicies: [policy],
      }),
    );

    expect(requestPrompt).toMatch(/Identity Attachment.*wajib/is);
    expect(requestPrompt).toMatch(/maks.*5 MiB/is);
    expect(requestPrompt).toContain("application/pdf");
    expect(requestPrompt).toContain("image/png");
    expect(objectionPrompt).not.toContain("Identity Attachment");
    expect(objectionPrompt).not.toMatch(/maks.*5 MiB/is);
  });
});
