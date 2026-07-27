import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentLiveConfig, SkillDraft, TestScenarioDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { createTextSource } from "@/lib/knowledge/service";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import {
  syncPpidAdapterConnection,
  createProductionPpidAdapterSyncPorts,
} from "@/lib/mcp/service";
import { createSkillMarkdownFromProjection } from "@/lib/skills/skill-md";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { institutionScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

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
      instructions: [
        "Gunakan skill ini ketika warga ingin memeriksa permohonan yang sudah diajukan.",
        "Gunakan tool MCP read-only ppid.lookup_status jika nomor tiket tersedia.",
        "Jangan menyatakan permohonan tidak ada hanya karena MCP tidak tersedia atau hasilnya ambigu.",
        "Jangan meminta atau menampilkan data pribadi yang tidak diperlukan.",
      ].join("\n"),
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
      instructions: [
        "Gunakan skill ini untuk pertanyaan prosedur dan pengajuan permohonan informasi publik.",
        "Untuk pertanyaan prosedur, jawab hanya dari evidence RAG resmi dan tampilkan sumber.",
        "Untuk pengajuan baru, kumpulkan field satu per satu, tampilkan review, lalu minta konfirmasi eksplisit.",
        "Panggil ppid.create_information_request hanya setelah konfirmasi; jangan mengarang nomor tiket.",
      ].join("\n"),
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

async function ensurePublishedSkills(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  institutionId: string;
  agentId: string;
  adminId: string;
  skills: SkillDraft[];
}) {
  const lifecycle = createSkillLifecycleService(
    createSupabaseSkillRepository(),
  );
  const scope = institutionScope({ institutionId: input.institutionId, institutionSlug: "" });
  const context = {
    actorId: input.adminId,
    scope,
    agentId: GLOBAL_AGENT_ID,
  };
  const publishedSkillIds: string[] = [];

  for (const [sortOrder, skill] of input.skills.entries()) {
    const { data: existing, error: existingError } = await input.supabase
      .from("skills")
      .select("id,lock_version,publication_status")
      .eq("institution_id", input.institutionId)
      .eq("agent_id", input.agentId)
      .eq("name", skill.name)
      .maybeSingle();
    if (existingError) {
      throw new Error(`Skill lookup failed: ${existingError.message}`);
    }

    let skillId: string;
    let lockVersion: number;
    let publicationStatus: "published" | "unpublished";

    if (existing) {
      const { error: updateError } = await input.supabase
        .from("skills")
        .update({
          description: skill.description,
          instructions: skill.instructions,
          sort_order: sortOrder + 1,
        })
        .eq("id", existing.id)
        .eq("institution_id", input.institutionId)
        .eq("agent_id", input.agentId);
      if (updateError) {
        throw new Error(`Skill projection update failed: ${updateError.message}`);
      }
      skillId = existing.id;
      lockVersion = existing.lock_version;
      publicationStatus = existing.publication_status;
    } else {
      const markdown = createSkillMarkdownFromProjection({
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
      });
      const created = await lifecycle.create(context, {
        agentId: input.agentId,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        files: [{
          path: "SKILL.md",
          bytes: new TextEncoder().encode(markdown),
        }],
        source: "manual",
        modelName: null,
      });
      if (created.status !== "success") {
        throw new Error(`Skill creation failed: ${created.message}`);
      }
      skillId = created.skillId;
      lockVersion = created.lockVersion;
      publicationStatus = created.publicationStatus;
    }

    const { error: deleteFieldsError } = await input.supabase
      .from("skill_fields")
      .delete()
      .eq("institution_id", input.institutionId)
      .eq("skill_id", skillId);
    if (deleteFieldsError) {
      throw new Error(`Skill fields cleanup failed: ${deleteFieldsError.message}`);
    }

    if (skill.fields.length > 0) {
      const { error: fieldsError } = await input.supabase
        .from("skill_fields")
        .insert(skill.fields.map((field) => ({
          id: randomUUID(),
          institution_id: input.institutionId,
          skill_id: skillId,
          field_key: field.fieldKey,
          label: field.label,
          field_type: field.fieldType,
          is_required: field.required,
          sort_order: field.sortOrder,
          validation: field.validation as Json,
        })));
      if (fieldsError) {
        throw new Error(`Skill fields insert failed: ${fieldsError.message}`);
      }
    }

    if (publicationStatus !== "published") {
      const published = await lifecycle.publish(context, skillId, lockVersion);
      if (published.status !== "success") {
        throw new Error(`Skill publication failed: ${published.message}`);
      }
    }
    publishedSkillIds.push(skillId);
  }

  return publishedSkillIds;
}

async function replaceRequiredScenarios(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  institutionId: string;
  agentId: string;
  scenarios: TestScenarioDraft[];
}) {
  const { error: deleteError } = await input.supabase
    .from("agent_test_scenarios")
    .delete()
    .eq("institution_id", input.institutionId)
    .eq("agent_id", input.agentId);
  if (deleteError) {
    throw new Error(`Scenario cleanup failed: ${deleteError.message}`);
  }

  if (input.scenarios.length === 0) return;
  const { error: insertError } = await input.supabase
    .from("agent_test_scenarios")
    .insert(input.scenarios.map((scenario) => ({
      id: scenario.id,
      institution_id: input.institutionId,
      agent_id: input.agentId,
      name: scenario.name,
      input: scenario.input,
      is_required: scenario.required,
      sort_order: scenario.sortOrder,
      assertions: scenario.assertions as Json,
    })));
  if (insertError) {
    throw new Error(`Scenario insert failed: ${insertError.message}`);
  }
}

async function loadHealthyPpidAdapter(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
): Promise<{
  connectionId: string;
  revision: number;
  toolsByName: Record<string, string>;
} | null> {
  const { data: connection, error: connectionError } = await supabase
    .from("mcp_connections")
    .select("id,discovery_revision")
    .eq("institution_id", institutionId)
    .eq("name", "PPID Adapter")
    .eq("status", "healthy")
    .maybeSingle();
  if (connectionError) {
    throw new Error(`PPID Adapter lookup failed: ${connectionError.message}`);
  }
  if (!connection) return null;

  const { data: tools, error: toolsError } = await supabase
    .from("mcp_tools")
    .select("id,name")
    .eq("institution_id", institutionId)
    .eq("connection_id", connection.id)
    .eq("is_active", true);
  if (toolsError) {
    throw new Error(`PPID tool lookup failed: ${toolsError.message}`);
  }
  if (!tools || tools.length !== 7) return null;

  return {
    connectionId: connection.id,
    revision: connection.discovery_revision,
    toolsByName: Object.fromEntries(tools.map((tool) => [tool.name, tool.id])),
  };
}

async function main() {
  const endpoint = process.env.PPID_ADAPTER_ENDPOINT;
  const bearerToken =
    process.env.PPID_ADAPTER_BEARER_TOKEN ??
    process.env.PPID_MCP_ACCESS_TOKEN;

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

  let synced;
  if (endpoint && bearerToken && bearerToken.length >= 32) {
    synced = await syncPpidAdapterConnection({
      actorId: adminId,
      institutionId,
      endpoint,
      bearerToken,
    }, createProductionPpidAdapterSyncPorts(supabase));
  } else {
    synced = await loadHealthyPpidAdapter(supabase, institutionId);
    if (!synced) {
      throw new Error(
        "A healthy PPID Adapter or PPID_ADAPTER_ENDPOINT with a 32-character MCP token is required",
      );
    }
  }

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

  await replaceRequiredScenarios({
    supabase,
    institutionId,
    agentId: bootstrap.agent.id,
    scenarios: bootstrap.agent.scenarios,
  });

  const skillIds = await ensurePublishedSkills({
    supabase,
    institutionId,
    agentId,
    adminId,
    skills: bootstrap.skills,
  });

  const live = await loadLiveGovAgent(institutionId, agentId);
  if (live.skills.length < bootstrap.skills.length) {
    throw new Error("Published Skill verification failed");
  }
  if (live.tools.filter((tool) => tool.available).length !== 7) {
    throw new Error("Healthy MCP tool verification failed");
  }

  process.stdout.write(`${[
    `Agent: ${agentId}`,
    `LockVersion: ${lockVersion}`,
    `Connection: ${synced.connectionId}`,
    `Revision: ${synced.revision}`,
    `Source: ${sourceId}`,
    `Skills: ${skillIds.join(",")}`,
  ].join("\n")}\n`);
}

if (process.argv[1]?.endsWith("bootstrap-ppid-mvp.ts")) {
  void main().catch((error) => {
    process.stderr.write(`Bootstrap failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
