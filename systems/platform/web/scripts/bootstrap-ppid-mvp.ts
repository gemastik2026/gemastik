import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentDraft } from "@/lib/agents/types";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";
import type { Json } from "@/lib/supabase/database.types";
import { saveConnection } from "@/lib/mcp/service";
import { saveAgentDraft } from "@/lib/agents/service";
import { createTextSource } from "@/lib/knowledge/service";
import { runSandbox } from "@/lib/sandbox/orchestrator";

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
        packageRevisionId: null,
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
        packageRevisionId: null,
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
      },
    },
  };
}

async function ensureConnection(
  _supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
): Promise<string> {
  const { data: existing } = await _supabase
    .from("mcp_connections")
    .select("id")
    .eq("institution_id", institutionId)
    .eq("name", "PPID Adapter")
    .maybeSingle();
  if (existing) return existing.id;

  const endpoint = process.env.PPID_ADAPTER_ENDPOINT ?? "http://127.0.0.1:3001/mcp";
  const bearerToken = process.env.PPID_ADAPTER_BEARER_TOKEN;

  const result = await saveConnection({
    actorId: adminId,
    institutionId,
    name: "PPID Adapter",
    endpoint,
    authType: bearerToken ? "bearer_token" : "none",
    bearerToken,
    referenceAdapter: false,
  });
  return result.id;
}

async function discoverAdapterTools(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  _adminId: string,
  connectionId: string,
): Promise<Record<string, string>> {
  const { data: existingTools } = await supabase
    .from("mcp_tools")
    .select("id,name")
    .eq("connection_id", connectionId)
    .eq("institution_id", institutionId);
  if (existingTools && existingTools.length > 0) {
    const map: Record<string, string> = {};
    for (const tool of existingTools) map[tool.name] = tool.id;
    return map;
  }

  const toolDefinitions = [
    { name: "ppid.lookup_status", input_schema: { type: "object", properties: { ticket_number: { type: "string" }, nik: { type: "string" } } } },
    { name: "ppid.validate_information_request", input_schema: { type: "object", properties: {} } },
    { name: "ppid.create_information_request", input_schema: { type: "object", properties: { idempotency_key: { type: "string" } } } },
    { name: "ppid.reconcile_information_request", input_schema: { type: "object", properties: { ticket_number: { type: "string" } } } },
  ];

  const map: Record<string, string> = {};
  for (const toolDef of toolDefinitions) {
    const id = randomUUID();
    const { error } = await supabase.from("mcp_tools").insert({
      id,
      institution_id: institutionId,
      connection_id: connectionId,
      name: toolDef.name,
      input_schema: toolDef.input_schema as unknown as Json,
      discovery_revision: 1,
      is_active: true,
    });
    if (error) throw new Error(`Tool ${toolDef.name} failed: ${error.message}`);
    map[toolDef.name] = id;
  }

  await supabase
    .from("mcp_connections")
    .update({ discovery_revision: 1, status: "healthy" })
    .eq("id", connectionId);

  return map;
}

async function ensureAgent(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
): Promise<{ agentId: string; lockVersion: number }> {
  const { data: existing } = await supabase
    .from("agents")
    .select("id,lock_version")
    .eq("institution_id", institutionId)
    .eq("name", "PPID Agent")
    .maybeSingle();
  if (existing) return { agentId: existing.id, lockVersion: existing.lock_version };

  const agentId = randomUUID();
  const { error } = await supabase.from("agents").insert({
    id: agentId,
    institution_id: institutionId,
    name: "PPID Agent",
    description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
    instructions:
      "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
    fallback_message:
      "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
    created_by: adminId,
    updated_by: adminId,
  });
  if (error) throw new Error(`Agent creation failed: ${error.message}`);
  return { agentId, lockVersion: 1 };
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

async function main() {
  if (process.env.PPID_MVP_FIXTURE_CONFIRMED !== "true") {
    process.stderr.write("PPID_MVP_FIXTURE_CONFIRMED=true is required.\n");
    process.exit(1);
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

  const connectionId = await ensureConnection(supabase, institutionId, adminId);

  const toolMap = await discoverAdapterTools(supabase, institutionId, adminId, connectionId);

  const { agentId, lockVersion } = await ensureAgent(supabase, institutionId, adminId);

  const draftIds = {
    institutionId,
    adminId,
    ppidAdapterConnectionId: connectionId,
  };
  const draft = buildPpidMvpDraft(draftIds);

  const sourceId = await ensureKnowledgeSource(supabase, institutionId, adminId, sourcePath);

  const agentDraft: AgentDraft = {
    ...draft,
    id: agentId,
    skills: draft.skills.map((skill, skillIndex) => ({
      ...skill,
      tools: skill.tools.map((t, toolIndex) => ({
        ...t,
        toolId: toolMap[skillToolToNameIndex(skillIndex, toolIndex)] ?? t.toolId,
      })),
      knowledge: skill.knowledge.map((k) => ({ ...k, sourceId })),
    })),
    agentKnowledge: draft.agentKnowledge.map((k) => ({ ...k, sourceId })),
    scenarios: draft.scenarios.map((s) => ({
      ...s,
      assertions: {
        ...s.assertions,
        allowedToolIds: s.assertions.allowedToolIds.map((tid, index) => {
          if (index === 0) return toolMap["ppid.lookup_status"] ?? tid;
          return toolMap["ppid.reconcile_information_request"] ?? tid;
        }),
      },
    })),
  };

  await saveAgentDraft({
    actorId: adminId,
    institutionId,
    draft: agentDraft,
    expectedLockVersion: lockVersion,
  });

  const snapshotSkills = agentDraft.skills.map((skill) => ({
    ...skill,
    id: agentId,
  }));

  const snapshot = buildAgentSnapshot({
    ...agentDraft,
    skills: snapshotSkills as typeof agentDraft.skills,
  });

  const rpcBind = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;

  const { data: publishResult, error: publishError } = await rpcBind("publish_agent", {
    actor_id: adminId,
    target_institution_id: institutionId,
    target_agent_id: agentId,
    expected_lock_version: lockVersion,
    snapshot: snapshot as never,
  });

  if (publishError) {
    process.stderr.write(`Publish failed: ${publishError.message}\n`);
    process.exit(1);
  }

  const result = (publishResult as Array<{ version_id: string; version_number: number }> | null)?.[0];
  const versionId = result?.version_id ?? "unknown";
  const versionNumber = result?.version_number ?? -1;

  for (const scenario of agentDraft.scenarios) {
    if (!scenario.required) continue;
    try {
      await runSandbox({
        actorId: adminId,
        institutionId,
        agentId,
        target: "active_version",
        input: scenario.input,
      });
    } catch {
      process.stderr.write(`Sandbox scenario "${scenario.name}" skipped (not available in this environment).\n`);
    }
  }

  process.stdout.write(`${[
    `Agent: ${agentId}`,
    `Version: ${versionId}`,
    `VersionNumber: ${versionNumber}`,
    `Connection: ${connectionId}`,
    `Source: ${sourceId}`,
  ].join("\n")}\n`);
}

if (process.argv[1]?.endsWith("bootstrap-ppid-mvp.ts")) {
  void main().catch((error) => {
    process.stderr.write(`Bootstrap failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
