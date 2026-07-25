import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentDraft } from "@/lib/agents/types";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";
import type { Json } from "@/lib/supabase/database.types";
import { saveAgentDraft } from "@/lib/agents/service";
import { createTextSource } from "@/lib/knowledge/service";
import { runSandbox } from "@/lib/sandbox/orchestrator";
import {
  syncPpidAdapterConnection,
  createProductionPpidAdapterSyncPorts,
} from "@/lib/mcp/service";

type BootstrapIds = {
  institutionId: string;
  adminId: string;
  ppidAdapterConnectionId: string;
};

export function buildPpidMvpDraft(ids: BootstrapIds): AgentDraft {
  const agentId = randomUUID();
  const lookupToolId = randomUUID();
  const validateToolId = randomUUID();
  const createToolId = randomUUID();
  const reconcileToolId = randomUUID();
  const skillPelacakanId = randomUUID();
  const skillPermohonanId = randomUUID();
  const fieldIdentifierId = randomUUID();
  const fieldNamaLengkapId = randomUUID();
  const fieldNikId = randomUUID();
  const fieldAlamatId = randomUUID();
  const fieldPekerjaanId = randomUUID();
  const fieldNoTelponId = randomUUID();
  const fieldEmailId = randomUUID();
  const fieldRincianInformasiId = randomUUID();
  const fieldTujuanPenggunaanId = randomUUID();
  const fieldCaraMemperolehId = randomUUID();
  const fieldCaraMendapatkanSalinanId = randomUUID();
  const scenarioId = randomUUID();
  const sourceId = randomUUID();

  return {
    id: agentId,
    institutionId: ids.institutionId,
    name: "PPID Agent",
    description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
    instructions:
      "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
    fallbackMessage:
      "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
    lockVersion: 1,
    skills: [
      {
        id: skillPelacakanId,
        name: "Pelacakan Status",
        description: "Memeriksa status permohonan informasi yang sudah diajukan.",
        instructions: "",
        active: true,
        sortOrder: 1,
        fields: [
          {
            id: fieldIdentifierId,
            fieldKey: "identifier",
            label: "Nomor Tiket / NIK",
            fieldType: "text" as const,
            required: true,
            sortOrder: 1,
            validation: { minLength: 1, maxLength: 120 },
          },
        ],
        knowledge: [{ sourceId, required: true }],
        tools: [
          { toolId: lookupToolId, required: true, mutation: false, requiresConfirmation: false },
          { toolId: reconcileToolId, required: false, mutation: false, requiresConfirmation: false },
        ],
        intentExamples: [
          "Saya ingin mengecek status permohonan",
          "Cek tiket PPID saya",
          "Status permohonan informasi saya bagaimana?",
        ],
        outputSchema: {},
        humanHandoff: { enabled: true, reason: "Laporan tidak ditemukan" },
        packageRevisionId: randomUUID(),
      },
      {
        id: skillPermohonanId,
        name: "Permohonan Informasi",
        description: "Mengajukan permohonan informasi publik baru.",
        instructions: "",
        active: true,
        sortOrder: 2,
        fields: [
          {
            id: fieldNamaLengkapId,
            fieldKey: "nama_lengkap",
            label: "Nama Lengkap",
            fieldType: "text" as const,
            required: true,
            sortOrder: 1,
            validation: { minLength: 1, maxLength: 120 },
          },
          {
            id: fieldNikId,
            fieldKey: "nik",
            label: "NIK",
            fieldType: "text" as const,
            required: true,
            sortOrder: 2,
            validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
          {
            id: fieldAlamatId,
            fieldKey: "alamat",
            label: "Alamat",
            fieldType: "textarea" as const,
            required: true,
            sortOrder: 3,
            validation: { minLength: 1, maxLength: 500 },
          },
          {
            id: fieldPekerjaanId,
            fieldKey: "pekerjaan",
            label: "Pekerjaan",
            fieldType: "text" as const,
            required: true,
            sortOrder: 4,
            validation: { minLength: 1, maxLength: 100 },
          },
          {
            id: fieldNoTelponId,
            fieldKey: "no_telpon",
            label: "No. Telepon",
            fieldType: "phone" as const,
            required: true,
            sortOrder: 5,
            validation: { minLength: 10, maxLength: 20 },
          },
          {
            id: fieldEmailId,
            fieldKey: "email",
            label: "Email",
            fieldType: "email" as const,
            required: true,
            sortOrder: 6,
            validation: { minLength: 1, maxLength: 200 },
          },
          {
            id: fieldRincianInformasiId,
            fieldKey: "rincian_informasi",
            label: "Rincian Informasi",
            fieldType: "textarea" as const,
            required: true,
            sortOrder: 7,
            validation: { minLength: 1, maxLength: 2000 },
          },
          {
            id: fieldTujuanPenggunaanId,
            fieldKey: "tujuan_penggunaan",
            label: "Tujuan Penggunaan",
            fieldType: "textarea" as const,
            required: true,
            sortOrder: 8,
            validation: { minLength: 1, maxLength: 500 },
          },
          {
            id: fieldCaraMemperolehId,
            fieldKey: "cara_memperoleh",
            label: "Cara Memperoleh Informasi",
            fieldType: "select" as const,
            required: true,
            sortOrder: 9,
            validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] },
          },
          {
            id: fieldCaraMendapatkanSalinanId,
            fieldKey: "cara_mendapatkan_salinan",
            label: "Cara Mendapatkan Salinan",
            fieldType: "select" as const,
            required: true,
            sortOrder: 10,
            validation: { options: ["ambil_langsung", "email", "pos", "kurir"] },
          },
        ],
        knowledge: [{ sourceId, required: true }],
        tools: [
          { toolId: validateToolId, required: false, mutation: false, requiresConfirmation: false },
          { toolId: createToolId, required: true, mutation: true, requiresConfirmation: true },
        ],
        intentExamples: [
          "Saya ingin mengajukan permohonan informasi",
          "Minta data PPID",
          "Saya ingin informasi umum tentang PPID",
        ],
        outputSchema: {},
        humanHandoff: { enabled: true, reason: "Permohonan gagal diproses" },
        packageRevisionId: randomUUID(),
      },
    ],
    agentKnowledge: [],
    scenarios: [
      {
        id: scenarioId,
        name: "Cek status permohonan",
        input: "Saya ingin mengecek status permohonan PPID saya",
        required: true,
        sortOrder: 1,
        assertions: {
          citationRequired: false,
          allowedToolIds: [lookupToolId],
          deniedToolIds: [],
          expectedStatus: "passed" as const,
        },
      },
    ],
    runtime: {
      accessPolicies: [
        {
          operation: "ppid.lookup_status",
          mode: "public",
          lookupKeys: ["ticket_number", "nik"],
          fieldSensitivity: { ticket_number: "public", nik: "personal" },
          publicProjection: ["ticket_number", "nama_lengkap", "status", "tanggal_masuk"],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        },
        {
          operation: "ppid.validate_information_request",
          mode: "public",
          lookupKeys: [],
          fieldSensitivity: {},
          publicProjection: [],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        },
        {
          operation: "ppid.create_information_request",
          mode: "identity_verification",
          lookupKeys: ["nik"],
          fieldSensitivity: {
            nik: "sensitive",
            nama_lengkap: "personal",
            alamat: "personal",
            pekerjaan: "personal",
            email: "personal",
            no_telpon: "personal",
            rincian_informasi: "public",
            tujuan_penggunaan: "public",
            cara_memperoleh: "public",
            cara_mendapatkan_salinan: "public",
          },
          publicProjection: ["ticket_number", "status"],
          documentVisibility: "adapter_explicit",
          consentPurpose: "pemrosesan_permohonan_informasi",
          adapterPolicyRef: "ppid.pemohonan",
          fallback: "staff_handoff",
        },
        {
          operation: "ppid.reconcile_information_request",
          mode: "staff_handoff",
          lookupKeys: ["ticket_number"],
          fieldSensitivity: { ticket_number: "public" },
          publicProjection: [],
          documentVisibility: "none",
          consentPurpose: null,
          adapterPolicyRef: null,
          fallback: "deny",
        },
      ],
      resources: [],
      documentPolicy: {
        uploadMode: "adapter_direct",
        maxBytes: 5_242_880,
        mimeTypes: ["image/jpeg", "image/png", "application/pdf"],
        fields: {
          ktp: {
            required: true,
            maxBytes: 5_242_880,
            mimeTypes: ["image/jpeg", "image/png", "application/pdf"],
            maxFiles: 1,
          },
          tor: {
            required: false,
            maxBytes: 10_485_760,
            mimeTypes: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
            maxFiles: 1,
          },
        },
      },
    },
  };
}

async function ensureAgent(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
): Promise<{ agentId: string; lockVersion: number }> {
  const existing = await supabase.from("agents")
    .select("id,lock_version")
    .eq("institution_id", institutionId)
    .single();
  if (existing.error) {
    throw new Error(`Workspace agent lookup failed: ${existing.error.message}`);
  }
  const configured = await supabase.from("agents")
    .update({
      name: "PPID Agent",
      description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
      instructions: "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
      fallback_message: "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
      updated_by: adminId,
    })
    .eq("id", existing.data.id)
    .eq("institution_id", institutionId)
    .select("id,lock_version")
    .single();
  if (configured.error) {
    throw new Error(`Workspace agent configuration failed: ${configured.error.message}`);
  }
  return { agentId: configured.data.id, lockVersion: configured.data.lock_version };
}

async function ensureKnowledgeSource(
  _supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
  sourcePath: string,
): Promise<string> {
  const { data: existing } = await _supabase
    .from("knowledge_sources")
    .select("id")
    .eq("institution_id", institutionId)
    .eq("title", "PPID Regulasi")
    .maybeSingle();
  if (existing) return existing.id;

  let text: string;
  try {
    text = readFileSync(sourcePath, "utf8");
  } catch {
    text = "Peraturan PPID Kabupaten Bojonegoro tentang pelayanan informasi publik.";
  }

  const result = await createTextSource({
    actorId: adminId,
    institutionId,
    title: "PPID Regulasi",
    text,
  });
  return result.sourceId;
}

type KnownToolName = "ppid.lookup_status" | "ppid.validate_information_request" | "ppid.create_information_request" | "ppid.reconcile_information_request";

function skillToolToNameIndex(skillIndex: number, toolIndex: number): KnownToolName {
  if (skillIndex === 0) {
    return toolIndex === 0 ? "ppid.lookup_status" : "ppid.reconcile_information_request";
  }
  return toolIndex === 0 ? "ppid.validate_information_request" : "ppid.create_information_request";
}

export function buildResolvedPpidDraft(input: {
  institutionId: string;
  adminId: string;
  agentId: string;
  connectionId: string;
  sourceId: string;
  toolsByName: Readonly<Record<string, string>>;
  lockVersion: number;
}): AgentDraft {
  const ids: BootstrapIds = {
    institutionId: input.institutionId,
    adminId: input.adminId,
    ppidAdapterConnectionId: input.connectionId,
  };
  const draft = buildPpidMvpDraft(ids);

  const agentDraft: AgentDraft = {
    ...draft,
    id: input.agentId,
    skills: draft.skills.map((skill, skillIndex) => ({
      ...skill,
      tools: skill.tools.map((t, toolIndex) => ({
        ...t,
        toolId: input.toolsByName[skillToolToNameIndex(skillIndex, toolIndex)] ?? t.toolId,
      })),
      knowledge: skill.knowledge.map((k) => ({ ...k, sourceId: input.sourceId })),
    })),
    agentKnowledge: draft.agentKnowledge.map((k) => ({ ...k, sourceId: input.sourceId })),
    scenarios: draft.scenarios.map((s) => ({
      ...s,
      assertions: {
        ...s.assertions,
        allowedToolIds: s.assertions.allowedToolIds.map((tid, index) => {
          if (index === 0) return input.toolsByName["ppid.lookup_status"] ?? tid;
          return input.toolsByName["ppid.reconcile_information_request"] ?? tid;
        }),
      },
    })),
  };

  return agentDraft;
}

export async function publishPpidAgent(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  actorId: string;
  institutionId: string;
  agentId: string;
  expectedLockVersion: number;
  draft: AgentDraft;
}): Promise<{ versionId: string; versionNumber: number }> {
  const snapshotSkills = input.draft.skills.map((skill) => ({
    ...skill,
    id: input.agentId,
  }));

  const snapshot = buildAgentSnapshot({
    ...input.draft,
    skills: snapshotSkills as typeof input.draft.skills,
  });

  const rpcBind = input.supabase.rpc.bind(input.supabase) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;

  const { data: publishResult, error: publishError } = await rpcBind("publish_agent", {
    actor_id: input.actorId,
    target_institution_id: input.institutionId,
    target_agent_id: input.agentId,
    expected_lock_version: input.expectedLockVersion,
    snapshot: snapshot as never,
  });

  if (publishError) throw new Error(`Publish failed: ${publishError.message}`);

  const result = (publishResult as Array<{ version_id: string; version_number: number }> | null)?.[0];
  if (!result) throw new Error("Publish returned no version data");
  return { versionId: result.version_id, versionNumber: result.version_number };
}

async function main() {
  const endpoint = process.env.PPID_ADAPTER_ENDPOINT;
  const bearerToken = process.env.PPID_ADAPTER_BEARER_TOKEN;
  if (!endpoint || !bearerToken || bearerToken.length < 32) {
    throw new Error(
      "PPID_ADAPTER_ENDPOINT and a 32-character PPID_ADAPTER_BEARER_TOKEN are required",
    );
  }

  const slug = process.argv[2];
  const sourcePath = process.argv[3];
  if (!slug || !sourcePath) {
    process.stderr.write("Usage: tsx scripts/bootstrap-ppid-mvp.ts <institution-slug> <source-path>\n");
    process.exit(1);
  }

  const supabase = createAdminSupabase();

  const { data: institution, error: instError } = await supabase
    .from("institutions")
    .select("id")
    .eq("slug", slug)
    .single();
  if (instError || !institution) {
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

  const synced = await syncPpidAdapterConnection({
    actorId: adminId,
    institutionId,
    endpoint,
    bearerToken,
  }, createProductionPpidAdapterSyncPorts(supabase));

  const { agentId, lockVersion } = await ensureAgent(supabase, institutionId, adminId);

  const sourceId = await ensureKnowledgeSource(supabase, institutionId, adminId, sourcePath);

  const agentDraft = buildResolvedPpidDraft({
    institutionId,
    adminId,
    agentId,
    connectionId: synced.connectionId,
    sourceId,
    toolsByName: synced.toolsByName,
    lockVersion,
  });

  const saved = await saveAgentDraft({
    actorId: adminId,
    institutionId,
    draft: agentDraft,
    expectedLockVersion: lockVersion,
  });

  for (const scenario of agentDraft.scenarios.filter((item) => item.required)) {
    const run = await runSandbox({
      actorId: adminId,
      institutionId,
      agentId,
      target: "draft",
      scenarioId: scenario.id,
      input: scenario.input,
    });
    if (run.status !== "completed" || run.assertions?.passed !== true) {
      throw new Error(`Required scenario failed: ${scenario.name}`);
    }
  }

  const published = await publishPpidAgent({
    supabase,
    actorId: adminId,
    institutionId,
    agentId,
    expectedLockVersion: saved.lockVersion,
    draft: agentDraft,
  });

  process.stdout.write(`${[
    `Agent: ${agentId}`,
    `Version: ${published.versionId}`,
    `VersionNumber: ${published.versionNumber}`,
    `Connection: ${synced.connectionId}`,
    `Revision: ${synced.revision}`,
    `Source: ${sourceId}`,
  ].join("\n")}\n`);
}

if (process.argv[1]?.endsWith("bootstrap-ppid-mvp.ts")) {
  void main().catch((error) => {
    process.stderr.write(`Bootstrap failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
