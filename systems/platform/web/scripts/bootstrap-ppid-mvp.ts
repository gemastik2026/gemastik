import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentLiveConfig, SkillDraft, TestScenarioDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { saveLiveAgentConfig } from "@/lib/agents/service";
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

export type PpidBootstrapResult = {
  agent: AgentLiveConfig;
  skills: SkillDraft[];
  scenarios: TestScenarioDraft[];
  knowledgeSources: Array<{ sourceId: string; title: string }>;
  mcpConnection: { connectionId: string; revision: number; toolsByName: Record<string, string> };
};

export function buildPpidMvpBootstrap(ids: BootstrapIds): PpidBootstrapResult {
  const agentId = randomUUID();
  const lookupToolId = randomUUID();
  const validateToolId = randomUUID();
  const createToolId = randomUUID();
  const reconcileToolId = randomUUID();
  const skillPelacakanId = randomUUID();
  const skillPermohonanId = randomUUID();
  const scenarioId = randomUUID();
  const sourceId = randomUUID();

  const skills: SkillDraft[] = [
    {
      id: skillPelacakanId,
      name: "Pelacakan Status",
      description: "Memeriksa status permohonan informasi yang sudah diajukan.",
      instructions: "",
      active: true,
      sortOrder: 1,
      fields: [
        {
          id: randomUUID(),
          fieldKey: "identifier",
          label: "Nomor Tiket / NIK",
          fieldType: "text",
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
        { id: randomUUID(), fieldKey: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true, sortOrder: 1, validation: { minLength: 1, maxLength: 120 } },
        { id: randomUUID(), fieldKey: "nik", label: "NIK", fieldType: "text", required: true, sortOrder: 2, validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" } },
        { id: randomUUID(), fieldKey: "alamat", label: "Alamat", fieldType: "textarea", required: true, sortOrder: 3, validation: { minLength: 1, maxLength: 500 } },
        { id: randomUUID(), fieldKey: "pekerjaan", label: "Pekerjaan", fieldType: "text", required: true, sortOrder: 4, validation: { minLength: 1, maxLength: 100 } },
        { id: randomUUID(), fieldKey: "no_telpon", label: "No. Telepon", fieldType: "phone", required: true, sortOrder: 5, validation: { minLength: 10, maxLength: 20 } },
        { id: randomUUID(), fieldKey: "email", label: "Email", fieldType: "email", required: true, sortOrder: 6, validation: { minLength: 1, maxLength: 200 } },
        { id: randomUUID(), fieldKey: "rincian_informasi", label: "Rincian Informasi", fieldType: "textarea", required: true, sortOrder: 7, validation: { minLength: 1, maxLength: 2000 } },
        { id: randomUUID(), fieldKey: "tujuan_penggunaan", label: "Tujuan Penggunaan", fieldType: "textarea", required: true, sortOrder: 8, validation: { minLength: 1, maxLength: 500 } },
        { id: randomUUID(), fieldKey: "cara_memperoleh", label: "Cara Memperoleh Informasi", fieldType: "select", required: true, sortOrder: 9, validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] } },
        { id: randomUUID(), fieldKey: "cara_mendapatkan_salinan", label: "Cara Mendapatkan Salinan", fieldType: "select", required: true, sortOrder: 10, validation: { options: ["ambil_langsung", "email", "pos", "kurir"] } },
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
  ];

  const scenarios: TestScenarioDraft[] = [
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
        expectedStatus: "passed",
      },
    },
  ];

  const agent: AgentLiveConfig = {
    id: agentId,
    institutionId: ids.institutionId,
    name: "PPID Agent",
    description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
    instructions: "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
    fallbackMessage: "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
    lockVersion: 1,
    scenarios,
  };

  return {
    agent,
    skills,
    scenarios,
    knowledgeSources: [{ sourceId, title: "PPID Regulasi" }],
    mcpConnection: { connectionId: ids.ppidAdapterConnectionId, revision: 0, toolsByName: {} },
  };
}

export function buildResolvedPpidBootstrap(input: {
  institutionId: string;
  adminId: string;
  agentId: string;
  connectionId: string;
  sourceId: string;
  toolsByName: Readonly<Record<string, string>>;
  lockVersion: number;
}): PpidBootstrapResult {
  const ids: BootstrapIds = {
    institutionId: input.institutionId,
    adminId: input.adminId,
    ppidAdapterConnectionId: input.connectionId,
  };
  const result = buildPpidMvpBootstrap(ids);

  const resolvedSkills = result.skills.map((skill, skillIndex) => ({
    ...skill,
    tools: skill.tools.map((t, toolIndex) => ({
      ...t,
      toolId: skillToolToNameIndex(skillIndex, toolIndex, input.toolsByName) ?? t.toolId,
    })),
    knowledge: skill.knowledge.map((k) => ({ ...k, sourceId: input.sourceId })),
  }));

  const resolvedScenarios = result.scenarios.map((s) => ({
    ...s,
    assertions: {
      ...s.assertions,
      allowedToolIds: s.assertions.allowedToolIds.map((tid, index) => {
        if (index === 0) return input.toolsByName["ppid.lookup_status"] ?? tid;
        return input.toolsByName["ppid.reconcile_information_request"] ?? tid;
      }),
    },
  }));

  return {
    agent: {
      ...result.agent,
      id: input.agentId,
      lockVersion: input.lockVersion,
      scenarios: resolvedScenarios,
    },
    skills: resolvedSkills,
    scenarios: resolvedScenarios,
    knowledgeSources: [{ sourceId: input.sourceId, title: "PPID Regulasi" }],
    mcpConnection: { connectionId: input.connectionId, revision: 0, toolsByName: { ...input.toolsByName } },
  };
}

type KnownToolName = "ppid.lookup_status" | "ppid.validate_information_request" | "ppid.create_information_request" | "ppid.reconcile_information_request";

function skillToolToNameIndex(skillIndex: number, toolIndex: number, toolsByName: Record<string, string>): string | undefined {
  const names: KnownToolName[] = skillIndex === 0
    ? ["ppid.lookup_status", "ppid.reconcile_information_request"]
    : ["ppid.validate_information_request", "ppid.create_information_request"];
  return toolsByName[names[toolIndex]];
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

  const bootstrap = buildResolvedPpidBootstrap({
    institutionId,
    adminId,
    agentId,
    connectionId: synced.connectionId,
    sourceId,
    toolsByName: synced.toolsByName,
    lockVersion,
  });

  const saved = await saveLiveAgentConfig({
    actorId: adminId,
    institutionId,
    agentId: bootstrap.agent.id,
    expectedLockVersion: lockVersion,
    name: bootstrap.agent.name,
    description: bootstrap.agent.description,
    instructions: bootstrap.agent.instructions,
    fallbackMessage: bootstrap.agent.fallbackMessage,
    scenarios: bootstrap.agent.scenarios,
  });

  for (const scenario of bootstrap.scenarios.filter((item) => item.required)) {
    const run = await runSandbox({
      actorId: adminId,
      institutionId,
      agentId,
      target: "live",
      scenarioId: scenario.id,
      input: scenario.input,
    });
    if (run.status !== "completed" || run.assertions?.passed !== true) {
      throw new Error(`Required scenario failed: ${scenario.name}`);
    }
  }

  process.stdout.write(`${[
    `Agent: ${agentId}`,
    `LockVersion: ${saved.lockVersion}`,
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
