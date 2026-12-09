import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AgentLiveConfig, SkillDraft } from "@/lib/agents/types";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { createTextSource } from "@/lib/knowledge/service";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";
import { createManualOpenAiYaml, createSkillMarkdownFromProjection } from "@/lib/skills/skill-md";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { saveConnection, checkConnection, discoverConnectionTools } from "@/lib/mcp/service";
import type { McpDiscoveredTool } from "@/lib/mcp/types";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import {
  createInstitutionManagementContext,
  type InstitutionManagementActorContext,
} from "@/lib/resources/management-context";
import type { VerifiedActor } from "@/lib/auth/types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

type Slug = "dukcapil" | "dpmptsp";
type FieldDefinition = {
  key: string;
  label: string;
  type: "text" | "date" | "textarea" | "select";
  required: boolean;
  pattern?: string;
  options?: string[];
};
type ServiceDefinition = {
  code: string;
  name: string;
  description: string;
  fields: FieldDefinition[];
  documents: Array<{
    fieldKey: string;
    label: string;
    required: boolean;
    mimeTypes: string[];
    maxBytes: number;
  }>;
  externalHandoff?: string;
};
export type InstitutionBootstrapDefinition = {
  slug: Slug;
  displayName: string;
  defaultEndpoint: string;
  toolNames: readonly string[];
  services: readonly ServiceDefinition[];
};
export type InstitutionBootstrapInput = {
  slug: Slug;
  institutionId: string;
  adminId: string;
  connectionId: string;
  sourceId: string;
  discoveryRevision: number;
  toolsByName: Record<string, string>;
  lockVersion: number;
};
export type InstitutionBootstrapResult = {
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
  mcpConnection: { connectionId: string; revision: number; toolsByName: Record<string, string> };
};

const commonDocumentFormats = ["pdf", "jpeg", "png"];
const definitions: Record<Slug, InstitutionBootstrapDefinition> = {
  dukcapil: {
    slug: "dukcapil",
    displayName: "Dukcapil Bojonegoro",
    defaultEndpoint: "http://dukcapil-mcp-server:8101/mcp",
    toolNames: [
      "dukcapil.list_services",
      "dukcapil.get_requirements",
      "dukcapil.get_application_status",
      "dukcapil.validate_birth_certificate",
      "dukcapil.submit_birth_certificate",
      "dukcapil.validate_e_ktp",
      "dukcapil.submit_e_ktp",
      "dukcapil.validate_migration",
      "dukcapil.submit_migration",
    ],
    services: [
      {
        code: "birth_certificate",
        name: "Akta Kelahiran",
        description: "Memandu warga mengurus akta kelahiran dengan berkas yang jelas.",
        fields: [
          { key: "full_name", label: "Nama lengkap", type: "text", required: true },
          { key: "nik", label: "NIK", type: "text", required: true, pattern: "^[0-9]{16}$" },
          { key: "birth_date", label: "Tanggal lahir", type: "date", required: true },
          { key: "birth_place", label: "Tempat lahir", type: "text", required: true },
          { key: "father_name", label: "Nama ayah", type: "text", required: true },
          { key: "mother_name", label: "Nama ibu", type: "text", required: true },
        ],
        documents: [
          {
            fieldKey: "birth_statement",
            label: "Surat keterangan lahir",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "family_card",
            label: "Kartu keluarga",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "parent_id",
            label: "Identitas orang tua",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
        ],
      },
      {
        code: "e_ktp",
        name: "KTP Elektronik",
        description: "Memandu pengajuan KTP elektronik baru, penggantian, atau perubahan data.",
        fields: [
          { key: "full_name", label: "Nama lengkap", type: "text", required: true },
          { key: "nik", label: "NIK", type: "text", required: true, pattern: "^[0-9]{16}$" },
          {
            key: "family_card_number",
            label: "Nomor kartu keluarga",
            type: "text",
            required: true,
            pattern: "^[0-9]{16}$",
          },
          { key: "address", label: "Alamat", type: "textarea", required: true },
          {
            key: "reason",
            label: "Keperluan",
            type: "select",
            required: true,
            options: ["new", "lost", "change_data"],
          },
        ],
        documents: [
          {
            fieldKey: "family_card",
            label: "Kartu keluarga",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "supporting_letter",
            label: "Surat pendukung",
            required: false,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
        ],
      },
      {
        code: "migration",
        name: "Pindah Domisili",
        description:
          "Memandu perpindahan domisili antarkabupaten dengan status yang dapat dilacak.",
        fields: [
          { key: "full_name", label: "Nama lengkap", type: "text", required: true },
          { key: "nik", label: "NIK", type: "text", required: true, pattern: "^[0-9]{16}$" },
          { key: "current_address", label: "Alamat asal", type: "textarea", required: true },
          { key: "destination_address", label: "Alamat tujuan", type: "textarea", required: true },
          { key: "reason", label: "Alasan pindah", type: "textarea", required: true },
        ],
        documents: [
          {
            fieldKey: "family_card",
            label: "Kartu keluarga",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "moving_letter",
            label: "Surat keterangan pindah",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
        ],
      },
    ],
  },
  dpmptsp: {
    slug: "dpmptsp",
    displayName: "DPMPTSP Bojonegoro",
    defaultEndpoint: "http://dpmptsp-mcp-server:8201/mcp",
    toolNames: [
      "dpmptsp.list_services",
      "dpmptsp.get_requirements",
      "dpmptsp.get_application_status",
      "dpmptsp.validate_research_clearance",
      "dpmptsp.submit_research_clearance",
      "dpmptsp.validate_advertisement_permit",
      "dpmptsp.submit_advertisement_permit",
      "dpmptsp.validate_health_worker_permit",
      "dpmptsp.submit_health_worker_permit",
    ],
    services: [
      {
        code: "research_clearance",
        name: "Rekomendasi Penelitian",
        description: "Memandu surat keterangan penelitian, KKL, atau KKN.",
        fields: [
          { key: "applicant_name", label: "Nama pemohon", type: "text", required: true },
          {
            key: "applicant_type",
            label: "Jenis pemohon",
            type: "select",
            required: true,
            options: ["individual", "organization"],
          },
          { key: "project_title", label: "Judul kegiatan", type: "text", required: true },
          { key: "location", label: "Lokasi kegiatan", type: "textarea", required: true },
          { key: "start_date", label: "Tanggal mulai", type: "date", required: true },
          { key: "end_date", label: "Tanggal selesai", type: "date", required: true },
        ],
        documents: [
          {
            fieldKey: "research_letter",
            label: "Surat pengantar",
            required: true,
            mimeTypes: ["pdf"],
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "proposal",
            label: "Proposal kegiatan",
            required: true,
            mimeTypes: ["pdf"],
            maxBytes: 10_485_760,
          },
        ],
      },
      {
        code: "advertisement_permit",
        name: "Izin Reklame",
        description: "Memandu pengajuan izin pemasangan reklame.",
        fields: [
          { key: "applicant_name", label: "Nama pemohon", type: "text", required: true },
          {
            key: "business_name",
            label: "Nama usaha atau organisasi",
            type: "text",
            required: true,
          },
          { key: "placement", label: "Lokasi pemasangan", type: "textarea", required: true },
          { key: "dimensions", label: "Ukuran reklame", type: "text", required: true },
          { key: "duration", label: "Durasi pemasangan", type: "text", required: true },
        ],
        documents: [
          {
            fieldKey: "design",
            label: "Desain reklame",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 10_485_760,
          },
          {
            fieldKey: "location_photo",
            label: "Foto lokasi",
            required: true,
            mimeTypes: ["jpeg", "png"],
            maxBytes: 5_242_880,
          },
        ],
      },
      {
        code: "health_worker_permit",
        name: "Izin Tenaga Kesehatan",
        description: "Memandu checklist izin praktik tenaga kesehatan.",
        externalHandoff:
          "Tahap lanjutan dapat memerlukan OSS atau sistem nasional terkait; jangan mengklaim handoff eksternal berhasil.",
        fields: [
          { key: "applicant_name", label: "Nama tenaga kesehatan", type: "text", required: true },
          { key: "nik", label: "NIK", type: "text", required: true, pattern: "^[0-9]{16}$" },
          {
            key: "profession",
            label: "Profesi",
            type: "select",
            required: true,
            options: ["nurse", "midwife", "pharmacist", "doctor", "other"],
          },
          { key: "facility_name", label: "Nama fasilitas", type: "text", required: true },
          { key: "service_address", label: "Alamat praktik", type: "textarea", required: true },
        ],
        documents: [
          {
            fieldKey: "identity",
            label: "Identitas pemohon",
            required: true,
            mimeTypes: commonDocumentFormats,
            maxBytes: 5_242_880,
          },
          {
            fieldKey: "diploma",
            label: "Ijazah atau sertifikat profesi",
            required: true,
            mimeTypes: ["pdf"],
            maxBytes: 10_485_760,
          },
          {
            fieldKey: "practice_recommendation",
            label: "Rekomendasi praktik",
            required: true,
            mimeTypes: ["pdf"],
            maxBytes: 5_242_880,
          },
        ],
      },
    ],
  },
};

export function getInstitutionBootstrapDefinition(slug: Slug): InstitutionBootstrapDefinition {
  return definitions[slug];
}

export function readInstitutionBootstrapConfig(env: NodeJS.ProcessEnv, slug: Slug) {
  const prefix = slug.toUpperCase();
  const definition = getInstitutionBootstrapDefinition(slug);
  const endpoint = env[`${prefix}_ADAPTER_ENDPOINT`]?.trim() || definition.defaultEndpoint;
  const bearerToken = env[`${prefix}_ADAPTER_BEARER_TOKEN`]?.trim();
  if (!bearerToken || bearerToken.length < 32)
    throw new Error(`${prefix}_ADAPTER_BEARER_TOKEN with at least 32 characters is required.`);
  try {
    new URL(endpoint);
  } catch {
    throw new Error(`${prefix}_ADAPTER_ENDPOINT must be a valid URL.`);
  }
  return { endpoint, bearerToken };
}

function skillField(field: FieldDefinition, sortOrder: number) {
  return {
    id: randomUUID(),
    fieldKey: field.key,
    label: field.label,
    fieldType: field.type,
    required: field.required,
    sortOrder,
    validation: {
      ...(field.pattern ? { pattern: field.pattern } : {}),
      ...(field.options ? { options: field.options } : {}),
      ...(field.type === "text" ? { minLength: 1, maxLength: 5000 } : {}),
    },
  } as SkillDraft["fields"][number];
}

function toolDraft(toolsByName: Record<string, string>, name: string) {
  const toolId = toolsByName[name];
  if (!toolId) throw new Error(`Discovered ${name} is missing.`);
  const mutation = name.includes(".submit_");
  return { toolId, required: true, mutation, requiresConfirmation: mutation };
}

function instructions(definition: InstitutionBootstrapDefinition, service: ServiceDefinition) {
  return [
    `# ${service.name}`,
    "",
    `Skill ini menangani ${service.description.toLowerCase()}`,
    "",
    "## Alur aman",
    "",
    "1. Baca persyaratan layanan dari tool instansi sebelum meminta field atau dokumen.",
    "2. Pertahankan data yang diberikan warga dan panggil validator MCP setiap kali draf berubah; jangan menyalin aturan bisnis ke Platform.",
    "3. Jangan mengirim submit sebelum validator menyatakan valid dan warga menyetujui ringkasan satu kali.",
    "4. Buat idempotency key di Platform saat gate submit dibuka; jangan meminta key kepada warga.",
    "5. Jangan mengarang tiket, status, keputusan, atau keberhasilan tanpa hasil tool aktual.",
    "6. Jangan mengulang NIK atau dokumen sensitif dalam jawaban.",
    ...(service.externalHandoff ? ["7. Handoff eksternal: " + service.externalHandoff] : []),
    "",
    `Instansi pemilik: ${definition.displayName}. Semua aturan field, dokumen, dan status berasal dari MCP instansi yang ditemukan saat bootstrap.`,
  ].join("\n");
}

function flowReference(definition: InstitutionBootstrapDefinition, service: ServiceDefinition) {
  return [
    `# Alur ${service.name}`,
    "",
    "1. Panggil get_requirements untuk mengambil persyaratan terbaru.",
    `2. Kumpulkan field: ${service.fields.map((field) => `\`${field.key}\``).join(", ")}.`,
    "3. Panggil validator sebelum submit dan ulangi bila ada feedback.",
    "4. Setelah satu persetujuan warga, kirim submit dengan idempotency key.",
    "5. Saat warga meminta status, pilih get_application_status secara kontekstual: gunakan nomor tiket atau NIK 16 digit dan page/page_size untuk melihat riwayat. Jangan meminta kode verifikasi atau mengulang NIK.",
    ...(service.externalHandoff ? ["", "## Batas eksternal", service.externalHandoff] : []),
    "",
    `Sumber kontrak: ${definition.displayName} MCP.`,
  ].join("\n");
}

function dataAndToolReference(
  definition: InstitutionBootstrapDefinition,
  service: ServiceDefinition,
) {
  const docs = service.documents.map(
    (doc) =>
      `- \`${doc.fieldKey}\`: ${doc.label}; ${doc.required ? "wajib" : "opsional"}; format ${doc.mimeTypes.join("/")}; maksimum ${String(doc.maxBytes)} byte.`,
  );
  return [
    `# Data dan tool ${definition.displayName}`,
    "",
    `Tool layanan: \`${definition.slug}.get_requirements\`, \`${definition.slug}.validate_${service.code}\`, \`${definition.slug}.submit_${service.code}\`, dan \`${definition.slug}.get_application_status\`.`,
    "",
    "## Dokumen",
    ...docs,
    "",
    "Tool name dan ID pada Skill selalu berasal dari hasil discovery bootstrap; jangan menebak ID atau menambahkan endpoint lain.",
  ].join("\n");
}

export function buildInstitutionMvpBootstrap(
  input: InstitutionBootstrapInput,
): InstitutionBootstrapResult {
  const definition = getInstitutionBootstrapDefinition(input.slug);
  for (const name of definition.toolNames)
    if (!input.toolsByName[name]) throw new Error(`Discovered ${name} is missing.`);
  const skills: SkillDraft[] = definition.services.map((service, index) => {
    const serviceToolNames = [
      `${input.slug}.get_requirements`,
      `${input.slug}.validate_${service.code}`,
      `${input.slug}.submit_${service.code}`,
      `${input.slug}.get_application_status`,
    ];
    if (index === 0) serviceToolNames.unshift(`${input.slug}.list_services`);
    return {
      id: randomUUID(),
      name: service.name,
      description: service.description,
      instructions: instructions(definition, service),
      active: true,
      sortOrder: index + 1,
      fields: service.fields.map(skillField),
      knowledge: [{ sourceId: input.sourceId, required: true }],
      tools: serviceToolNames.map((name) => toolDraft(input.toolsByName, name)),
      runtimeMetadata: {
        serviceCode: service.code,
        requirementsTool: `${input.slug}.get_requirements`,
        validationTool: `${input.slug}.validate_${service.code}`,
        submissionTool: `${input.slug}.submit_${service.code}`,
        statusTool: `${input.slug}.get_application_status`,
      },
      intentExamples: [
        `Saya ingin mengurus ${service.name.toLowerCase()}`,
        `Bantu cek syarat ${service.name.toLowerCase()}`,
      ],
      humanHandoff: { enabled: true, reason: `Alur ${service.name} memerlukan petugas` },
      packageRevisionId: randomUUID(),
    };
  });
  const packages = skills.map((skill, index) => {
    const service = definition.services[index];
    return {
      name: skill.name,
      files: [
        { path: "SKILL.md" as const, text: createSkillMarkdownFromProjection(skill) },
        { path: "agents/openai.yaml" as const, text: createManualOpenAiYaml(skill.name) },
        { path: "references/alur-layanan.md" as const, text: flowReference(definition, service) },
        {
          path: "references/data-dan-tool.md" as const,
          text: dataAndToolReference(definition, service),
        },
      ],
    };
  });
  return {
    agent: {
      id: GLOBAL_AGENT_ID,
      institutionId: input.institutionId,
      name: `${definition.displayName} Agent`,
      description: `Asisten layanan ${definition.displayName}.`,
      instructions: `Bantu warga menggunakan layanan ${definition.displayName} berdasarkan katalog dan tool MCP resmi.`,
      fallbackMessage: "Layanan instansi sedang tidak tersedia; silakan hubungi petugas.",
      lockVersion: input.lockVersion,
    },
    skills,
    packages,
    knowledgeSources: [{ sourceId: input.sourceId, title: `${definition.displayName} Layanan` }],
    mcpConnection: {
      connectionId: input.connectionId,
      revision: input.discoveryRevision,
      toolsByName: { ...input.toolsByName },
    },
  };
}

export function assertInstitutionLivePostcondition(input: {
  slug: Slug;
  institutionId: string;
  live: {
    skills: Array<{
      name: string;
      packageRevisionId?: string | null;
      institutionId?: string | null;
      runtimeMetadata?: {
        serviceCode?: string;
        requirementsTool?: string;
        validationTool?: string;
        submissionTool?: string;
        statusTool?: string;
      };
    }>;
    tools: Array<{ name: string; connectionId: string; available: boolean }>;
  };
  connectionId: string;
  toolsByName: Record<string, string>;
}) {
  const definition = getInstitutionBootstrapDefinition(input.slug);
  const expectedSkillNames = definition.services.map((service) => service.name).sort();
  const institutionSkills = input.live.skills.filter(
    (skill) => skill.institutionId === input.institutionId,
  );
  const actualSkillNames = institutionSkills.map((skill) => skill.name).sort();
  const bindingsReady = institutionSkills.every((skill) => {
    const service = definition.services.find((candidate) => candidate.name === skill.name);
    const metadata = skill.runtimeMetadata;
    if (!service || !metadata) return false;
    const expectedTools = {
      requirementsTool: `${input.slug}.get_requirements`,
      validationTool: `${input.slug}.validate_${service.code}`,
      submissionTool: `${input.slug}.submit_${service.code}`,
      statusTool: `${input.slug}.get_application_status`,
    };
    return (
      metadata.serviceCode === service.code &&
      metadata.requirementsTool === expectedTools.requirementsTool &&
      metadata.validationTool === expectedTools.validationTool &&
      metadata.submissionTool === expectedTools.submissionTool &&
      metadata.statusTool === expectedTools.statusTool &&
      Object.values(expectedTools).every((toolName) => Object.hasOwn(input.toolsByName, toolName))
    );
  });
  if (
    JSON.stringify(actualSkillNames) !== JSON.stringify(expectedSkillNames) ||
    institutionSkills.some((skill) => !skill.packageRevisionId) ||
    !bindingsReady
  )
    throw new Error(`${input.slug} live Skill postcondition failed.`);
  const adapterTools = input.live.tools.filter((tool) => tool.connectionId === input.connectionId);
  if (
    adapterTools.length !== definition.toolNames.length ||
    adapterTools.some((tool) => !tool.available || !Object.hasOwn(input.toolsByName, tool.name))
  )
    throw new Error(`${input.slug} live MCP tool postcondition failed.`);
}

export function formatInstitutionBootstrapReport(input: {
  slug: Slug;
  connectionId: string;
  discoveryRevision: number;
  skills: string[];
  verification: "passed" | "failed";
}) {
  return `${JSON.stringify({ institution: input.slug, connectionId: input.connectionId, discoveryRevision: input.discoveryRevision, skills: input.skills, verification: input.verification }, null, 2)}\n`;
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

async function loadInstitutionManagement(
  supabase: ReturnType<typeof createAdminSupabase>,
  slug: Slug,
): Promise<{
  institutionId: string;
  adminId: string;
  management: InstitutionManagementActorContext;
  institutionName: string;
}> {
  const { data: institution, error: institutionError } = await supabase
    .from("institutions")
    .select("id,slug,name,status")
    .eq("slug", slug)
    .single();
  if (institutionError) throw new Error(`Institution "${slug}" not found.`);
  const { data: membership, error: membershipError } = await supabase
    .from("institution_members")
    .select("user_id")
    .eq("institution_id", institution.id)
    .eq("role", "institution_admin")
    .eq("status", "active")
    .maybeSingle();
  if (membershipError || !membership)
    throw new Error(`No active institution_admin found for ${slug}.`);
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("email,display_name,global_role,disabled_at")
    .eq("id", membership.user_id)
    .single();
  if (profileError) throw new Error(`Institution admin profile not found for ${slug}.`);
  const verifiedMembership = {
    institutionId: institution.id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionLogoUrl: "",
    institutionStatus: institution.status,
    membershipStatus: "active" as const,
    role: "institution_admin" as const,
  };
  const actor: VerifiedActor = {
    id: membership.user_id,
    email: profile.email,
    displayName: profile.display_name,
    globalRole: profile.global_role,
    disabled: profile.disabled_at !== null,
    memberships: [verifiedMembership],
  };
  return {
    institutionId: institution.id,
    adminId: membership.user_id,
    institutionName: institution.name,
    management: createInstitutionManagementContext({ actor, membership: verifiedMembership }, slug),
  };
}

async function ensureInstitutionKnowledgeSource(
  supabase: ReturnType<typeof createAdminSupabase>,
  input: { institutionId: string; adminId: string; slug: Slug; title: string; sourcePath: string },
): Promise<string> {
  const text = readFileSync(input.sourcePath, "utf8");
  if (!text.trim()) throw new Error("Institution source file is empty.");
  const { data: space } = await supabase
    .from("knowledge_spaces")
    .select("id")
    .eq("owner_scope", "institution")
    .eq("institution_id", input.institutionId)
    .maybeSingle();
  if (space) {
    const { data: existing } = await supabase
      .from("knowledge_sources")
      .select("id")
      .eq("knowledge_space_id", space.id)
      .eq("title", input.title)
      .eq("is_active", true)
      .maybeSingle();
    if (existing?.id) return existing.id;
  }
  const created = await createTextSource({
    context: createSystemKnowledgeContext({
      actorId: input.adminId,
      institutionId: input.institutionId,
      institutionSlug: input.slug,
    }),
    title: input.title,
    text,
  });
  return created.sourceId;
}

async function syncInstitutionMcpConnection(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  management: InstitutionManagementActorContext;
  institutionId: string;
  definition: InstitutionBootstrapDefinition;
  endpoint: string;
  bearerToken: string;
}) {
  const { data: existing } = await input.supabase
    .from("mcp_connections")
    .select("id")
    .eq("institution_id", input.institutionId)
    .eq("name", `${input.definition.displayName} MCP`)
    .maybeSingle();
  const saved = await saveConnection({
    management: input.management,
    name: `${input.definition.displayName} MCP`,
    endpoint: input.endpoint,
    authType: "bearer_token",
    bearerToken: input.bearerToken,
    referenceAdapter: false,
    ...(existing?.id ? { id: existing.id } : {}),
  });
  const health = await checkConnection({ management: input.management, connectionId: saved.id });
  if (health.status !== "healthy")
    throw new Error(`${input.definition.displayName} MCP health check failed.`);
  const discovery = await discoverConnectionTools(
    { management: input.management, connectionId: saved.id },
    {
      validateTools(tools: ReadonlyArray<McpDiscoveredTool>) {
        const names = tools.map((tool) => tool.name).sort();
        const expected = [...input.definition.toolNames].sort();
        if (
          names.length !== expected.length ||
          names.some((name, index) => name !== expected[index])
        )
          throw new Error(`${input.definition.displayName} MCP discovery catalog mismatch.`);
      },
    },
  );
  if (discovery.toolCount !== input.definition.toolNames.length)
    throw new Error(
      `${input.definition.displayName} MCP discovery returned an unexpected tool count.`,
    );
  const { data: activeTools, error } = await input.supabase
    .from("mcp_tools")
    .select("id,name")
    .eq("connection_id", saved.id)
    .eq("is_active", true);
  if (error)
    throw new Error(`Active ${input.definition.displayName} MCP tools could not be loaded.`);
  const toolsByName = Object.fromEntries(activeTools.map((tool) => [tool.name, tool.id]));
  for (const name of input.definition.toolNames)
    if (!toolsByName[name]) throw new Error(`Discovered ${name} is not active.`);
  return { connectionId: saved.id, revision: discovery.revision, toolsByName };
}

async function ensurePublishedInstitutionSkills(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  management: InstitutionManagementActorContext;
  institutionId: string;
  skills: SkillDraft[];
  packages: InstitutionBootstrapResult["packages"];
}) {
  const lifecycle = createSkillLifecycleService(createSupabaseSkillRepository());
  const context = {
    management: input.management,
    targetScope: input.management.scope,
    agentId: GLOBAL_AGENT_ID,
  };
  for (const skill of input.skills) {
    const { data: existingSkills, error: lookupError } = await input.supabase
      .from("skills")
      .select("id,name,lock_version,publication_status")
      .eq("institution_id", input.institutionId)
      .eq("agent_id", GLOBAL_AGENT_ID)
      .eq("name", skill.name);
    if (lookupError) throw new Error(`Skill lookup failed: ${lookupError.message}`);
    const existing = existingSkills.at(0);
    const packageFiles = input.packages.find((candidate) => candidate.name === skill.name)?.files;
    if (!packageFiles) throw new Error(`Skill package missing for ${skill.name}.`);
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
        if (unpublished.status !== "success")
          throw new Error(`Skill unpublication failed: ${unpublished.message}`);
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
      if (created.status !== "success")
        throw new Error(`Skill creation failed: ${created.message}`);
      skillId = created.skillId;
      lockVersion = created.lockVersion;
    }
    const { error: deleteError } = await input.supabase
      .from("skill_fields")
      .delete()
      .eq("institution_id", input.institutionId)
      .eq("skill_id", skillId);
    if (deleteError) throw new Error(`Skill fields cleanup failed: ${deleteError.message}`);
    if (skill.fields.length > 0) {
      const { error: insertError } = await input.supabase.from("skill_fields").insert(
        skill.fields.map((field) => ({
          id: randomUUID(),
          institution_id: input.institutionId,
          skill_id: skillId,
          field_key: field.fieldKey,
          label: field.label,
          field_type: field.fieldType,
          is_required: field.required,
          sort_order: field.sortOrder,
          validation: field.validation,
        })),
      );
      if (insertError) throw new Error(`Skill fields insert failed: ${insertError.message}`);
    }
    const published = await lifecycle.publish(context, skillId, lockVersion);
    if (published.status !== "success")
      throw new Error(`Skill publication failed: ${published.message}`);
    const { error: metadataError } = await input.supabase
      .from("skills")
      .update({ runtime_metadata: skill.runtimeMetadata ?? {} })
      .eq("institution_id", input.institutionId)
      .eq("id", skillId);
    if (metadataError)
      throw new Error(`Skill runtime metadata update failed: ${metadataError.message}`);
  }
}

export async function main() {
  const slug = process.argv[2] as Slug | undefined;
  const sourcePath = process.argv[3];
  if (slug !== "dukcapil" && slug !== "dpmptsp") {
    process.stderr.write(
      "Usage: tsx scripts/bootstrap-institution-mvp.ts <dukcapil|dpmptsp> <source-path>\n",
    );
    process.exitCode = 1;
    return;
  }
  if (!sourcePath) {
    process.stderr.write("A source-path containing the institution service brief is required.\n");
    process.exitCode = 1;
    return;
  }
  const config = readInstitutionBootstrapConfig(process.env, slug);
  const definition = getInstitutionBootstrapDefinition(slug);
  const supabase = createAdminSupabase();
  const { institutionId, adminId, management } = await loadInstitutionManagement(supabase, slug);
  const synced = await syncInstitutionMcpConnection({
    supabase,
    management,
    institutionId,
    definition,
    endpoint: config.endpoint,
    bearerToken: config.bearerToken,
  });
  const sourceId = await ensureInstitutionKnowledgeSource(supabase, {
    institutionId,
    adminId,
    slug,
    title: `${definition.displayName} Layanan`,
    sourcePath,
  });
  const bootstrap = buildInstitutionMvpBootstrap({
    slug,
    institutionId,
    adminId,
    connectionId: synced.connectionId,
    sourceId,
    discoveryRevision: synced.revision,
    toolsByName: synced.toolsByName,
    lockVersion: await loadGlobalAgentLockVersion(supabase),
  });
  await ensurePublishedInstitutionSkills({
    supabase,
    management,
    institutionId,
    skills: bootstrap.skills,
    packages: bootstrap.packages,
  });
  const live = await loadLiveGovAgent();
  assertInstitutionLivePostcondition({
    slug,
    institutionId,
    live: { skills: live.skills, tools: live.tools },
    connectionId: synced.connectionId,
    toolsByName: synced.toolsByName,
  });
  process.stdout.write(
    formatInstitutionBootstrapReport({
      slug,
      connectionId: synced.connectionId,
      discoveryRevision: synced.revision,
      skills: bootstrap.skills.map((skill) => skill.name),
      verification: "passed",
    }),
  );
}

if (process.argv[1]?.endsWith("bootstrap-institution-mvp.ts"))
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Bootstrap failed."}\n`);
    process.exit(1);
  });
