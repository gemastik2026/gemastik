import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentLiveConfig, SkillDraft } from "@/lib/agents/types";
import { createTextSource } from "@/lib/knowledge/service";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import {
  PPID_ADAPTER_TOOL_NAMES,
  syncPpidAdapterConnection,
  createProductionPpidAdapterSyncPorts,
} from "@/lib/mcp/service";
import type { PpidAdapterToolCatalog, PpidAdapterToolName } from "@/lib/mcp/service";
import { createManualOpenAiYaml, createSkillMarkdownFromProjection } from "@/lib/skills/skill-md";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import {
  createInstitutionManagementContext,
  type InstitutionManagementActorContext,
} from "@/lib/resources/management-context";
import { assertPpidInstitutionSlug } from "@/lib/mcp/ppid-owner";
import type { VerifiedActor } from "@/lib/auth/types";

export type PpidBootstrapInput = {
  institutionId: string;
  adminId: string;
  connectionId: string;
  sourceId: string;
  discoveryRevision: number;
  toolsByName: PpidAdapterToolCatalog;
  lockVersion: number;
};

export type PpidBootstrapResult = {
  agent: AgentLiveConfig;
  skills: SkillDraft[];
  packages: Array<{
    name: string;
    files: Array<{
      path:
        | "SKILL.md"
        | "agents/openai.yaml"
        | "references/alur-layanan.md"
        | "references/data-dan-tool.md";
      text: string;
    }>;
  }>;
  knowledgeSources: Array<{ sourceId: string; title: string }>;
  mcpConnection: { connectionId: string; revision: number; toolsByName: PpidAdapterToolCatalog };
};

export const PPID_ADAPTER_COMPOSE_ENDPOINT = "http://ppid-mcp-server:8001/mcp";

const PPID_CANONICAL_SKILL_NAMES = [
  "Permohonan Informasi Publik",
  "Pelacakan Status Permohonan",
  "Pengajuan Keberatan",
] as const;

export function readPpidBootstrapConfig(env: NodeJS.ProcessEnv) {
  const endpoint = env.PPID_ADAPTER_ENDPOINT?.trim() || PPID_ADAPTER_COMPOSE_ENDPOINT;
  const bearerToken = env.PPID_ADAPTER_BEARER_TOKEN?.trim();
  if (!bearerToken || bearerToken.length < 32) {
    throw new Error("PPID_ADAPTER_BEARER_TOKEN with at least 32 characters is required.");
  }
  return { endpoint, bearerToken };
}

export function assertPpidLivePostcondition(input: {
  live: Pick<LiveGovAgent, "skills" | "tools">;
  connectionId: string;
  toolsByName: PpidAdapterToolCatalog;
}): void {
  const canonicalSkills = PPID_CANONICAL_SKILL_NAMES.map((name) =>
    input.live.skills.find((skill) => skill.name === name),
  );
  const actualSkillNames = input.live.skills.map((skill) => skill.name).sort();
  const expectedSkillNames = [...PPID_CANONICAL_SKILL_NAMES].sort();
  if (
    actualSkillNames.length !== expectedSkillNames.length ||
    actualSkillNames.some((name, index) => name !== expectedSkillNames[index]) ||
    canonicalSkills.some((skill) => !skill || !skill.packageRevisionId)
  ) {
    throw new Error("PPID live Skill postcondition failed.");
  }

  const adapterTools = input.live.tools.filter((tool) => tool.connectionId === input.connectionId);
  const actualNames = adapterTools.map((tool) => tool.name).sort();
  const expectedNames = [...PPID_ADAPTER_TOOL_NAMES].sort();
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index]) ||
    adapterTools.some((tool) => !tool.available) ||
    adapterTools.some((tool) => input.toolsByName[tool.name as PpidAdapterToolName] !== tool.id)
  ) {
    throw new Error("PPID live MCP tool postcondition failed.");
  }
}

export function formatPpidBootstrapReport(input: {
  connectionId: string;
  discoveryRevision: number;
  skills: string[];
  verification: "passed" | "failed";
}): string {
  return `${JSON.stringify(
    {
      connectionId: input.connectionId,
      discoveryRevision: input.discoveryRevision,
      skills: input.skills,
      verification: input.verification,
    },
    null,
    2,
  )}\n`;
}

const PPID_SKILL_INSTRUCTIONS = [
  "## Cara menggunakan referensi",
  "",
  "- Baca alur layanan (references/alur-layanan.md) saat menentukan tahap percakapan.",
  "- Baca data dan tool (references/data-dan-tool.md) sebelum memakai operasi PPID.",
  "- Gunakan ppid.get_service_statistics hanya untuk pertanyaan agregat dan sebagai operasi baca.",
  "",
  "## Batas keselamatan",
  "",
  "- Data contoh yang dibuat agen hanya ilustrasi format dan tidak boleh dipakai sebagai data resmi.",
  "- Jika warga berkata gunakan data contoh, tolak pengajuan resmi dan minta data asli warga; jangan mengubah contoh buatan agen menjadi identitas pemohon.",
  "- Nilai yang diberikan langsung oleh warga harus dipertahankan dan tidak diminta ulang tanpa alasan validasi yang konkret.",
  "- Pahami istilah natural warga berdasarkan makna field dan pilihan yang tersedia; susun nilai kanonis hanya jika maksudnya tidak ambigu. Jika ada lebih dari satu tafsir, tanyakan klarifikasi dan jangan menebak.",
  "- Jika manifest menunjukkan lampiran contextState=ready, lampiran sudah diunggah; jangan meminta warga mengunggah ulang.",
  "- Jawab pertanyaan informasi hanya dari hasil resmi ppid.search_public_information atau sumber resmi yang tersedia.",
  "- Jangan mengarang nomor tiket, status, hasil pencarian, atau keberhasilan pengajuan; jangan klaim berhasil tanpa hasil tool.",
  "- Operasi ppid.create_information_request dan ppid.create_objection hanya boleh dijalankan setelah validator MCP menyatakan data valid dan warga menyetujui ringkasan pada satu-satunya gate Gov Agent.",
  "- Jangan mengulang NIK dalam jawaban.",
  "- Jika validator MCP mengembalikan feedback validasi, gunakan feedback tersebut untuk memperbaiki draft dari data warga lalu panggil validator lagi sampai valid; jangan menganggap pemanggilan tool sebagai keberhasilan.",
  "- Aksi tool hanya terjadi melalui tool call aktual. Ketika field draf sudah tersedia, panggil validator MCP sekarang tanpa prosa seperti akan memvalidasi, akan memproses, atau meminta warga menunggu.",
  "- Perlakukan hasil tool terakhir sebagai aksi yang sudah selesai. Jangan mengulang prosa bahwa tool akan dipanggil; setelah validasi berhasil, lanjutkan langsung ke persiapan lampiran dan submit_* untuk membuka gate.",
  "- Jika MCP tidak sehat, gagal autentikasi, terkena rate limit, atau kontraknya gagal, hentikan alur dan tawarkan pesan layanan sementara serta handoff ke PPID. Jangan retry mutasi ketika hasilnya tidak pasti.",
].join("\n");

const skillToolNames: Record<string, readonly PpidAdapterToolName[]> = {
  "Permohonan Informasi Publik": [
    "ppid.search_public_information",
    "ppid.validate_information_request",
    "ppid.create_information_request",
  ],
  "Pelacakan Status Permohonan": ["ppid.lookup_status", "ppid.reconcile_information_request"],
  "Pengajuan Keberatan": ["ppid.lookup_status", "ppid.validate_objection", "ppid.create_objection"],
};

function toolDraft(
  toolsByName: PpidAdapterToolCatalog,
  name: PpidAdapterToolName,
  mutation: boolean,
  required: boolean,
) {
  const toolId = toolsByName[name];
  if (!toolId) throw new Error(`Discovered PPID tool is missing: ${name}`);
  return {
    toolId,
    required,
    mutation,
    requiresConfirmation: mutation,
  };
}

function lookupRecord<T>(record: Record<string, T>, key: string, errorMessage: string): T {
  if (!Object.hasOwn(record, key)) throw new Error(errorMessage);
  return record[key];
}

function toolsForSkill(toolsByName: PpidAdapterToolCatalog, name: string) {
  const names = lookupRecord(skillToolNames, name, `Unknown PPID skill: ${name}`);
  return names.map((toolName) =>
    toolDraft(
      toolsByName,
      toolName,
      toolName === "ppid.create_information_request" || toolName === "ppid.create_objection",
      toolName !== "ppid.reconcile_information_request",
    ),
  );
}

export function buildPpidMvpBootstrap(input: PpidBootstrapInput): PpidBootstrapResult {
  const sourceId = input.sourceId;

  const skills: SkillDraft[] = [
    {
      id: randomUUID(),
      name: "Permohonan Informasi Publik",
      description: "Memandu pemohon hingga permohonan informasi berhasil diregistrasi.",
      instructions: PPID_SKILL_INSTRUCTIONS,
      active: true,
      sortOrder: 1,
      fields: [
        {
          id: randomUUID(),
          fieldKey: "nama_lengkap",
          label: "Nama Lengkap",
          fieldType: "text",
          required: true,
          sortOrder: 1,
          validation: { minLength: 1, maxLength: 255 },
        },
        {
          id: randomUUID(),
          fieldKey: "nik",
          label: "NIK",
          fieldType: "text",
          required: true,
          sortOrder: 2,
          validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
        },
        {
          id: randomUUID(),
          fieldKey: "alamat",
          label: "Alamat",
          fieldType: "textarea",
          required: true,
          sortOrder: 3,
          validation: { minLength: 1, maxLength: 5000 },
        },
        {
          id: randomUUID(),
          fieldKey: "pekerjaan",
          label: "Pekerjaan",
          fieldType: "text",
          required: true,
          sortOrder: 4,
          validation: { minLength: 1, maxLength: 255 },
        },
        {
          id: randomUUID(),
          fieldKey: "no_telpon",
          label: "Nomor Telepon",
          fieldType: "phone",
          required: true,
          sortOrder: 5,
          validation: { minLength: 8, maxLength: 15, pattern: "^[0-9]{8,15}$" },
        },
        {
          id: randomUUID(),
          fieldKey: "email",
          label: "Email",
          fieldType: "email",
          required: true,
          sortOrder: 6,
          validation: { minLength: 1, maxLength: 255 },
        },
        {
          id: randomUUID(),
          fieldKey: "rincian_informasi",
          label: "Rincian Informasi",
          fieldType: "textarea",
          required: true,
          sortOrder: 7,
          validation: { minLength: 1, maxLength: 20000 },
        },
        {
          id: randomUUID(),
          fieldKey: "tujuan_penggunaan",
          label: "Tujuan Penggunaan",
          fieldType: "textarea",
          required: true,
          sortOrder: 8,
          validation: { minLength: 1, maxLength: 20000 },
        },
        {
          id: randomUUID(),
          fieldKey: "cara_memperoleh",
          label: "Cara Memperoleh",
          fieldType: "select",
          required: true,
          sortOrder: 9,
          validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] },
        },
        {
          id: randomUUID(),
          fieldKey: "cara_mendapatkan_salinan",
          label: "Cara Mendapatkan Salinan",
          fieldType: "select",
          required: true,
          sortOrder: 10,
          validation: { options: ["ambil_langsung", "email", "pos", "kurir"] },
        },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: toolsForSkill(input.toolsByName, "Permohonan Informasi Publik"),
      intentExamples: [
        "Saya ingin mengajukan permohonan informasi publik",
        "Bantu saya meminta data PPID",
      ],
      humanHandoff: { enabled: true, reason: "Permohonan gagal diproses" },
      runtimeMetadata: {
        validationTool: "ppid.validate_information_request",
        submissionTool: "ppid.create_information_request",
      },
      packageRevisionId: randomUUID(),
    },
    {
      id: randomUUID(),
      name: "Pelacakan Status Permohonan",
      description: "Memeriksa status dan tahapan permohonan berdasarkan nomor registrasi.",
      instructions: PPID_SKILL_INSTRUCTIONS,
      active: true,
      sortOrder: 2,
      fields: [
        {
          id: randomUUID(),
          fieldKey: "ticket_number",
          label: "Nomor Tiket",
          fieldType: "text",
          required: true,
          sortOrder: 1,
          validation: { minLength: 1, maxLength: 50 },
        },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: toolsForSkill(input.toolsByName, "Pelacakan Status Permohonan"),
      intentExamples: ["Saya ingin mengecek status permohonan", "Cek tiket PPID saya"],
      humanHandoff: { enabled: true, reason: "Permohonan tidak ditemukan" },
      runtimeMetadata: {
        statusTool: "ppid.lookup_status",
      },
      packageRevisionId: randomUUID(),
    },
    {
      id: randomUUID(),
      name: "Pengajuan Keberatan",
      description: "Membantu warga menyiapkan pengajuan keberatan kepada Atasan PPID.",
      instructions: PPID_SKILL_INSTRUCTIONS,
      active: true,
      sortOrder: 3,
      fields: [
        {
          id: randomUUID(),
          fieldKey: "nomor_permohonan",
          label: "Nomor Permohonan",
          fieldType: "text",
          required: true,
          sortOrder: 1,
          validation: { minLength: 1, maxLength: 50 },
        },
        {
          id: randomUUID(),
          fieldKey: "nama_lengkap",
          label: "Nama Lengkap",
          fieldType: "text",
          required: true,
          sortOrder: 2,
          validation: { minLength: 2, maxLength: 255 },
        },
        {
          id: randomUUID(),
          fieldKey: "email",
          label: "Email",
          fieldType: "email",
          required: true,
          sortOrder: 3,
          validation: { minLength: 1, maxLength: 255 },
        },
        {
          id: randomUUID(),
          fieldKey: "alamat",
          label: "Alamat",
          fieldType: "textarea",
          required: true,
          sortOrder: 4,
          validation: { minLength: 5, maxLength: 5000 },
        },
        {
          id: randomUUID(),
          fieldKey: "no_telpon",
          label: "Nomor Telepon",
          fieldType: "phone",
          required: true,
          sortOrder: 5,
          validation: { minLength: 8, maxLength: 30 },
        },
        {
          id: randomUUID(),
          fieldKey: "jenis_keberatan",
          label: "Jenis Keberatan",
          fieldType: "select",
          required: true,
          sortOrder: 6,
          validation: {
            options: [
              "Penolakan atas permintaan informasi berdasarkan alasan pengecualian",
              "Tidak disediakannya informasi berkala",
              "Tidak ditanggapinya permintaan informasi",
              "Permintaan informasi ditanggapi tidak sebagaimana yang diminta",
              "Tidak dipenuhinya permintaan informasi",
              "Pengenaan biaya yang tidak wajar",
              "Penyampaian informasi yang melebihi waktu yang diatur",
            ],
          },
        },
        {
          id: randomUUID(),
          fieldKey: "alasan_keberatan",
          label: "Alasan Keberatan",
          fieldType: "textarea",
          required: true,
          sortOrder: 7,
          validation: { minLength: 10, maxLength: 20000 },
        },
        {
          id: randomUUID(),
          fieldKey: "kasus_posisi",
          label: "Kasus Posisi",
          fieldType: "textarea",
          required: true,
          sortOrder: 8,
          validation: { minLength: 10, maxLength: 20000 },
        },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: toolsForSkill(input.toolsByName, "Pengajuan Keberatan"),
      runtimeMetadata: {
        validationTool: "ppid.validate_objection",
        submissionTool: "ppid.create_objection",
        statusTool: "ppid.lookup_status",
      },
      intentExamples: ["Saya ingin mengajukan keberatan", "Ajukan keberatan atas permohonan saya"],
      humanHandoff: { enabled: true, reason: "Keberatan gagal diproses" },
      packageRevisionId: randomUUID(),
    },
  ];

  const agent: AgentLiveConfig = {
    id: GLOBAL_AGENT_ID,
    institutionId: input.institutionId,
    name: "PPID Agent",
    description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
    instructions:
      "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
    fallbackMessage: "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
    lockVersion: input.lockVersion,
  };

  return {
    agent,
    skills,
    packages: skills.map((skill) => ({
      name: skill.name,
      files: [
        { path: "SKILL.md", text: createSkillMarkdownFromProjection(skill) },
        { path: "agents/openai.yaml", text: createManualOpenAiYaml(skill.name) },
        { path: "references/alur-layanan.md", text: flowReference(skill.name) },
        { path: "references/data-dan-tool.md", text: dataAndToolReference(skill.name) },
      ],
    })),
    knowledgeSources: [{ sourceId, title: "PPID Regulasi" }],
    mcpConnection: {
      connectionId: input.connectionId,
      revision: input.discoveryRevision,
      toolsByName: { ...input.toolsByName },
    },
  };
}

const flowReferences: Record<string, string> = {
  "Permohonan Informasi Publik": [
    "# Alur layanan",
    "",
    "1. Jika informasi sudah terbuka, cari dengan ppid.search_public_information dan jawab hanya dari hasil PPID.",
    "2. Jika warga memerlukan pengajuan baru, kumpulkan field satu per satu lalu panggil ppid.validate_information_request untuk validasi draft sebelum menyiapkan lampiran atau memasuki gate pengiriman.",
    "3. Jika validator MCP menolak draft, jelaskan umpan balik secara natural, perbaiki argumen berdasarkan percakapan, dan ulangi validasi sampai MCP menyatakan valid. KTP pada field ktp wajib mengikuti policy MCP; lampiran tor hanya dipakai jika policy MCP mengizinkannya.",
    "4. Setelah validator menyatakan draft valid dan lampiran siap, panggil submit_* melalui gate pengiriman untuk menampilkan satu ringkasan lengkap; setelah warga menyetujuinya, platform langsung mengirim data tanpa consent, review, atau konfirmasi kedua. Jangan menunggu persetujuan hanya dalam prosa.",
    "5. Jika hasil submit tidak pasti, jangan mengulang submit; rekonsiliasi dengan idempotency key atau handoff.",
    "6. Data contoh yang dibuat agen hanya ilustrasi dan tidak boleh dipakai untuk permohonan resmi; minta data asli warga.",
    "7. Lampiran dengan contextState=ready sudah diunggah; jangan meminta warga mengunggah KTP yang sama lagi.",
    "8. Jangan klaim berhasil tanpa hasil tool yang menyatakan validasi, persiapan, pengiriman, atau nomor tiket.",
  ].join("\n"),
  "Pelacakan Status Permohonan": [
    "# Alur layanan",
    "",
    "1. Utamakan nomor tiket dan panggil ppid.lookup_status.",
    "2. Jelaskan hanya status yang dikembalikan PPID.",
    "3. Gunakan ppid.reconcile_information_request hanya sebagai operasi baca untuk mengonfirmasi pengajuan idempoten sebelumnya.",
    "4. Jika MCP tidak tersedia, jangan menyimpulkan bahwa permohonan tidak ada.",
    "5. Data contoh yang dibuat agen hanya ilustrasi dan tidak boleh dipakai sebagai data resmi; minta data asli warga.",
    "6. Lampiran dengan contextState=ready sudah diunggah; jangan meminta warga mengunggah file yang sama lagi.",
    "7. Jangan klaim berhasil tanpa hasil tool yang menyatakan status atau rekonsiliasi.",
  ].join("\n"),
  "Pengajuan Keberatan": [
    "# Alur layanan",
    "",
    "1. Verifikasi nomor permohonan dengan ppid.lookup_status.",
    "2. Kumpulkan identitas dan dasar keberatan yang wajib, lalu panggil ppid.validate_objection setiap ada field baru atau perubahan.",
    "3. Setelah validator menyatakan data valid, tampilkan ringkasan dan minta satu persetujuan sebelum ppid.create_objection.",
    "4. Jika hasil pengiriman tidak pasti, jangan retry otomatis; handoff atau rekonsiliasi sesuai instruksi petugas.",
    "5. Data contoh yang dibuat agen hanya ilustrasi dan tidak boleh dipakai untuk keberatan resmi; minta data asli warga.",
    "6. Lampiran dengan contextState=ready sudah diunggah; jangan meminta warga mengunggah file yang sama lagi.",
    "7. Jangan klaim berhasil tanpa hasil tool yang menyatakan validasi atau pengiriman.",
  ].join("\n"),
};

const operationGuidance: Record<PpidAdapterToolName, string> = {
  "ppid.validate_information_request": "baca untuk memvalidasi draft permohonan",
  "ppid.create_information_request":
    "tulis untuk mengirim permohonan informasi setelah gate Gov Agent",
  "ppid.validate_objection": "baca untuk memvalidasi draft keberatan dan kecocokan pemohon",
  "ppid.create_objection": "tulis untuk mengirim keberatan setelah gate Gov Agent",
  "ppid.lookup_status": "baca untuk mengambil status permohonan",
  "ppid.search_public_information": "baca untuk mencari informasi resmi PPID",
  "ppid.get_service_statistics": "baca hanya untuk pertanyaan agregat; bukan operasi pengajuan",
  "ppid.reconcile_information_request": "baca untuk mengonfirmasi pengajuan idempoten sebelumnya",
};

function flowReference(name: string) {
  return lookupRecord(flowReferences, name, `Unknown PPID skill: ${name}`);
}

function dataAndToolReference(name: string) {
  const operations = lookupRecord(skillToolNames, name, `Unknown PPID skill: ${name}`);
  return [
    "# Data dan tool PPID",
    "",
    `Operasi utama paket ini: ${operations.map((operation) => `\`${operation}\``).join(", ")}.`,
    "",
    "Operasi yang tersedia dari koneksi PPID Adapter yang sehat:",
    ...PPID_ADAPTER_TOOL_NAMES.map(
      (operation) => `- \`${operation}\`: ${operationGuidance[operation]}.`,
    ),
    "",
    "Operasi tulis tidak boleh dijalankan sebelum data lengkap, setiap perubahan lolos validator MCP, dan satu persetujuan atas ringkasan diterima melalui gate Gov Agent.",
    "`idempotency_key` dibuat oleh platform setelah persetujuan ringkasan; jangan mengumpulkannya dari warga.",
    "## Validasi bisnis oleh MCP",
    "",
    "Untuk draft permohonan informasi, gunakan `ppid.validate_information_request` setiap kali field baru atau perubahan field diterima, termasuk ketika draft masih parsial; panggil lagi sebelum persiapan lampiran dan gate pengiriman.",
    "Jika validator MCP memberi umpan balik, pertahankan data warga, perbaiki argumen secara agentic, lalu coba lagi dengan memanggil validator sampai valid. Jangan membuat normalizer, alias, atau validasi bisnis paralel di platform.",
    "",
    "## Lampiran",
    "",
    "- Gunakan `read_turn_attachments` untuk memahami lampiran yang ditawarkan warga.",
    "- Cocokkan setiap lampiran dengan policy MCP; gunakan `prepare_mcp_attachments` hanya jika policy MCP mengizinkan pengiriman.",
    "- KTP pada field `ktp` wajib mengikuti policy MCP; lampiran `tor` hanya dipakai jika policy MCP mengizinkannya.",
    "- Data contoh yang dibuat agen hanya ilustrasi dan tidak boleh dipakai sebagai data resmi; minta data asli warga.",
    "- Nilai yang diberikan langsung oleh warga tetap dipertahankan; jangan mengisi field yang kosong dengan contoh buatan agen.",
    "- Lampiran dengan `contextState=ready` sudah diunggah; jangan meminta warga mengunggah file yang sama lagi.",
    "- Jika warga meminta KTP ready dipakai untuk pengajuan informasi, panggil `prepare_mcp_attachments` dengan operasi dan field policy yang tepat sebelum gate Gov Agent.",
    "- Jangan klaim validasi, persiapan, pengiriman, atau nomor tiket berhasil tanpa hasil tool.",
  ].join("\n");
}

async function loadGlobalAgentLockVersion(
  supabase: ReturnType<typeof createAdminSupabase>,
): Promise<number> {
  const { data, error } = await supabase
    .from("agents")
    .select("lock_version")
    .eq("id", GLOBAL_AGENT_ID)
    .single();
  if (error) throw new Error(`Global agent lookup failed: ${error.message}`);
  return data.lock_version;
}

export function resolveKnowledgeSourceLookup(input: {
  data: { id: string } | null;
  error: unknown;
}): string | null {
  if (input.error) throw new Error("PPID knowledge source lookup failed.");
  return input.data?.id ?? null;
}

export function resolveActiveKnowledgeSourceLookup(input: {
  data: {
    id: string;
    is_active: boolean;
    indexed_revision_id: string | null;
    active_revision_id: string | null;
    serving_state: "serving" | "not_serving";
  } | null;
  error: unknown;
}): string | null {
  if (input.error) throw new Error("PPID knowledge source lookup failed.");
  if (
    !input.data?.is_active ||
    !input.data.indexed_revision_id ||
    input.data.active_revision_id !== input.data.indexed_revision_id ||
    input.data.serving_state !== "serving"
  )
    return null;
  return input.data.id;
}

export function resolvePpidKnowledgeSpaceLookup(input: {
  data: { id: string } | null;
  error: unknown;
}): string | null {
  if (input.error) throw new Error("PPID knowledge space lookup failed.");
  return input.data?.id ?? null;
}

async function ensureKnowledgeSource(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
  sourcePath: string,
): Promise<string> {
  let text: string;
  try {
    text = readFileSync(sourcePath, "utf8");
  } catch {
    throw new Error("PPID source file could not be read.");
  }
  if (!text.trim()) throw new Error("PPID source file is empty.");

  const { data: institution } = await supabase
    .from("institutions")
    .select("slug")
    .eq("id", institutionId)
    .maybeSingle();
  if (!institution?.slug) throw new Error("Bootstrap institution slug is unavailable.");
  const spaceLookup = await supabase
    .from("knowledge_spaces")
    .select("id")
    .eq("owner_scope", "institution")
    .eq("institution_id", institutionId)
    .maybeSingle();
  const spaceId = resolvePpidKnowledgeSpaceLookup(spaceLookup);
  const existingId =
    spaceId === null
      ? null
      : resolveActiveKnowledgeSourceLookup(
          await supabase
            .from("knowledge_sources")
            .select("id,is_active,indexed_revision_id,active_revision_id,serving_state")
            .eq("knowledge_space_id", spaceId)
            .eq("title", "PPID Regulasi")
            .eq("is_active", true)
            .not("indexed_revision_id", "is", null)
            .not("active_revision_id", "is", null)
            .eq("serving_state", "serving")
            .maybeSingle(),
        );
  if (existingId !== null) return existingId;

  const result = await createTextSource({
    context: createSystemKnowledgeContext({
      actorId: adminId,
      institutionId,
      institutionSlug: institution.slug,
    }),
    title: "PPID Regulasi",
    text,
  });
  return result.sourceId;
}

async function ensurePublishedSkills(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  management: InstitutionManagementActorContext;
  skills: SkillDraft[];
  packages: PpidBootstrapResult["packages"];
}) {
  const lifecycle = createSkillLifecycleService(createSupabaseSkillRepository());
  const context = {
    management: input.management,
    targetScope: input.management.scope,
    agentId: GLOBAL_AGENT_ID,
  };
  const institutionId = input.management.scope.institutionId;
  const publishedSkillIds: string[] = [];

  for (const skill of input.skills) {
    const legacyName =
      skill.name === "Permohonan Informasi Publik"
        ? "Permohonan Informasi"
        : skill.name === "Pelacakan Status Permohonan"
          ? "Pelacakan Status"
          : null;
    const { data: existingSkills, error: existingError } = await input.supabase
      .from("skills")
      .select("id,name,lock_version,publication_status")
      .eq("institution_id", institutionId)
      .eq("agent_id", GLOBAL_AGENT_ID)
      .in("name", legacyName ? [skill.name, legacyName] : [skill.name]);
    if (existingError) {
      throw new Error(`Skill lookup failed: ${existingError.message}`);
    }
    const existing =
      existingSkills.find((candidate) => candidate.name === skill.name) ?? existingSkills.at(0);
    const packageFiles = input.packages.find((candidate) => candidate.name === skill.name)?.files;
    if (!packageFiles) throw new Error(`PPID package files missing for ${skill.name}`);
    const files = packageFiles.map((file) => ({
      path: file.path,
      bytes: new TextEncoder().encode(file.text),
    }));

    let skillId: string;
    let lockVersion: number;

    if (existing) {
      let expectedLockVersion = existing.lock_version;
      if (existing.publication_status === "published") {
        const unpublished = await lifecycle.unpublish(context, existing.id, expectedLockVersion);
        if (unpublished.status !== "success") {
          throw new Error(`Skill unpublication failed: ${unpublished.message}`);
        }
        expectedLockVersion = unpublished.lockVersion;
      }

      const saved = await lifecycle.save(context, existing.id, {
        agentId: GLOBAL_AGENT_ID,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        files,
        source: "migration",
        modelName: null,
        expectedLockVersion,
      });
      if (saved.status !== "success") throw new Error(`Skill update failed: ${saved.message}`);
      skillId = saved.skillId;
      lockVersion = saved.lockVersion;
    } else {
      const created = await lifecycle.create(context, {
        agentId: GLOBAL_AGENT_ID,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        files,
        source: "migration",
        modelName: null,
      });
      if (created.status !== "success") {
        throw new Error(`Skill creation failed: ${created.message}`);
      }
      skillId = created.skillId;
      lockVersion = created.lockVersion;
    }

    const { error: deleteFieldsError } = await input.supabase
      .from("skill_fields")
      .delete()
      .eq("institution_id", institutionId)
      .eq("skill_id", skillId);
    if (deleteFieldsError) {
      throw new Error(`Skill fields cleanup failed: ${deleteFieldsError.message}`);
    }

    if (skill.fields.length > 0) {
      const { error: fieldsError } = await input.supabase.from("skill_fields").insert(
        skill.fields.map((field) => ({
          id: randomUUID(),
          institution_id: institutionId,
          skill_id: skillId,
          field_key: field.fieldKey,
          label: field.label,
          field_type: field.fieldType,
          is_required: field.required,
          sort_order: field.sortOrder,
          validation: field.validation,
        })),
      );
      if (fieldsError) {
        throw new Error(`Skill fields insert failed: ${fieldsError.message}`);
      }
    }

    const published = await lifecycle.publish(context, skillId, lockVersion);
    if (published.status !== "success") {
      throw new Error(`Skill publication failed: ${published.message}`);
    }
    const { error: metadataError } = await input.supabase
      .from("skills")
      .update({ runtime_metadata: skill.runtimeMetadata ?? {} })
      .eq("institution_id", institutionId)
      .eq("id", skillId);
    if (metadataError) {
      throw new Error(`PPID runtime metadata update failed: ${metadataError.message}`);
    }
    publishedSkillIds.push(skillId);
  }

  return publishedSkillIds;
}

export async function main() {
  const slug = process.argv[2];
  const sourcePath = process.argv[3];
  if (!slug || !sourcePath) {
    process.stderr.write(
      "Usage: tsx scripts/bootstrap-ppid-mvp.ts <institution-slug> <source-path>\n",
    );
    process.exit(1);
  }
  assertPpidInstitutionSlug(slug);

  const supabase = createAdminSupabase();

  const { data: institution, error: instError } = await supabase
    .from("institutions")
    .select("id,slug,name,status")
    .eq("slug", slug)
    .single();
  if (instError) {
    process.stderr.write(`Institution "${slug}" not found.\n`);
    process.exit(1);
  }
  const institutionId = institution.id;

  const { data: membership, error: memberError } = await supabase
    .from("institution_members")
    .select("user_id")
    .eq("institution_id", institutionId)
    .eq("role", "institution_admin")
    .eq("status", "active")
    .maybeSingle();
  if (memberError || !membership) {
    process.stderr.write("No active institution_admin found.\n");
    process.exit(1);
  }
  const adminId = membership.user_id;
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("email,display_name,global_role,disabled_at")
    .eq("id", adminId)
    .single();
  if (profileError) {
    process.stderr.write("Institution admin profile not found.\n");
    process.exit(1);
  }
  const verifiedMembership = {
    institutionId,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionLogoUrl: "",
    institutionStatus: institution.status,
    membershipStatus: "active" as const,
    role: "institution_admin" as const,
  };
  const actor: VerifiedActor = {
    id: adminId,
    email: profile.email,
    displayName: profile.display_name,
    globalRole: profile.global_role,
    disabled: profile.disabled_at !== null,
    memberships: [verifiedMembership],
  };
  const management = createInstitutionManagementContext(
    {
      actor,
      membership: verifiedMembership,
    },
    slug,
  );

  const { endpoint, bearerToken } = readPpidBootstrapConfig(process.env);
  const synced = await syncPpidAdapterConnection(
    {
      management,
      institutionId,
      endpoint,
      bearerToken,
    },
    createProductionPpidAdapterSyncPorts(supabase),
  );

  const sourceId = await ensureKnowledgeSource(supabase, institutionId, adminId, sourcePath);

  const bootstrap = buildPpidMvpBootstrap({
    institutionId,
    adminId,
    connectionId: synced.connectionId,
    sourceId,
    discoveryRevision: synced.revision,
    toolsByName: synced.toolsByName,
    lockVersion: await loadGlobalAgentLockVersion(supabase),
  });

  await ensurePublishedSkills({
    supabase,
    management,
    skills: bootstrap.skills,
    packages: bootstrap.packages,
  });

  const live = await loadLiveGovAgent();
  assertPpidLivePostcondition({
    live,
    connectionId: synced.connectionId,
    toolsByName: synced.toolsByName,
  });

  process.stdout.write(
    formatPpidBootstrapReport({
      connectionId: synced.connectionId,
      discoveryRevision: synced.revision,
      skills: [...PPID_CANONICAL_SKILL_NAMES],
      verification: "passed",
    }),
  );
}

if (process.argv[1]?.endsWith("bootstrap-ppid-mvp.ts")) {
  void main().catch(() => {
    process.stderr.write("Bootstrap failed.\n");
    process.exit(1);
  });
}
