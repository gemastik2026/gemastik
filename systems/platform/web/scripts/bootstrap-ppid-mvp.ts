import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AgentLiveConfig, SkillDraft, TestScenarioDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { createTextSource } from "@/lib/knowledge/service";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";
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
  packages: Array<{
    name: string;
    files: Array<{ path: "SKILL.md" | "references/alur-layanan.md" | "references/data-dan-tool.md"; text: string }>;
  }>;
  scenarios: TestScenarioDraft[];
  knowledgeSources: Array<{ sourceId: string; title: string }>;
  mcpConnection: { connectionId: string; revision: number; toolsByName: Record<string, string> };
};

export function buildPpidMvpBootstrap(ids: BootstrapIds): PpidBootstrapResult {
  const lookupToolId = randomUUID();
  const validateToolId = randomUUID();
  const createToolId = randomUUID();
  const reconcileToolId = randomUUID();
  const createObjectionToolId = randomUUID();
  const scenarioId = randomUUID();
  const sourceId = randomUUID();

  const skills: SkillDraft[] = [
    {
      id: randomUUID(),
      name: "Permohonan Informasi Publik",
      description: "Memandu pemohon hingga permohonan informasi berhasil diregistrasi.",
      instructions: [
        "Gunakan untuk pengajuan permohonan informasi publik baru.",
        "Kumpulkan seluruh field wajib, lalu gunakan ppid.validate_information_request untuk memeriksa draft.",
        "Tampilkan ringkasan, minta persetujuan dan konfirmasi eksplisit; biarkan gate Gov Agent mengeksekusi ppid.create_information_request hanya sesudahnya.",
        "Jangan mengarang nomor tiket atau menampilkan data pribadi yang tidak diperlukan.",
        "Jika warga meminta isi lampiran dijelaskan, gunakan read_turn_attachments.",
        "Jika warga meminta lampiran dipakai dalam permohonan, cocokkan dengan policy MCP lalu gunakan prepare_mcp_attachments sebelum submit.",
        "Jika maksud atau field dokumen belum jelas, tanyakan kepada warga.",
      ].join("\n"),
      active: true,
      sortOrder: 1,
      fields: [
        { id: randomUUID(), fieldKey: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true, sortOrder: 1, validation: { minLength: 1, maxLength: 255 } },
        { id: randomUUID(), fieldKey: "nik", label: "NIK", fieldType: "text", required: true, sortOrder: 2, validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" } },
        { id: randomUUID(), fieldKey: "alamat", label: "Alamat", fieldType: "textarea", required: true, sortOrder: 3, validation: { minLength: 1, maxLength: 5000 } },
        { id: randomUUID(), fieldKey: "pekerjaan", label: "Pekerjaan", fieldType: "text", required: true, sortOrder: 4, validation: { minLength: 1, maxLength: 255 } },
        { id: randomUUID(), fieldKey: "no_telpon", label: "Nomor Telepon", fieldType: "phone", required: true, sortOrder: 5, validation: { minLength: 8, maxLength: 15, pattern: "^[0-9]{8,15}$" } },
        { id: randomUUID(), fieldKey: "email", label: "Email", fieldType: "email", required: true, sortOrder: 6, validation: { minLength: 1, maxLength: 255 } },
        { id: randomUUID(), fieldKey: "rincian_informasi", label: "Rincian Informasi", fieldType: "textarea", required: true, sortOrder: 7, validation: { minLength: 1, maxLength: 20000 } },
        { id: randomUUID(), fieldKey: "tujuan_penggunaan", label: "Tujuan Penggunaan", fieldType: "textarea", required: true, sortOrder: 8, validation: { minLength: 1, maxLength: 20000 } },
        { id: randomUUID(), fieldKey: "cara_memperoleh", label: "Cara Memperoleh", fieldType: "select", required: true, sortOrder: 9, validation: { options: ["melihat_membaca", "mendengarkan", "salinan"] } },
        { id: randomUUID(), fieldKey: "cara_mendapatkan_salinan", label: "Cara Mendapatkan Salinan", fieldType: "select", required: true, sortOrder: 10, validation: { options: ["ambil_langsung", "email", "pos", "kurir"] } },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: [
        { toolId: validateToolId, required: true, mutation: false, requiresConfirmation: false },
        { toolId: createToolId, required: true, mutation: true, requiresConfirmation: true },
      ],
      intentExamples: [
        "Saya ingin mengajukan permohonan informasi publik",
        "Bantu saya meminta data PPID",
      ],
      outputSchema: {},
      humanHandoff: { enabled: true, reason: "Permohonan gagal diproses" },
      packageRevisionId: randomUUID(),
    },
    {
      id: randomUUID(),
      name: "Pelacakan Status Permohonan",
      description: "Memeriksa status dan tahapan permohonan berdasarkan nomor registrasi.",
      instructions: [
        "Gunakan saat warga ingin melacak permohonan yang sudah diajukan.",
        "Gunakan ppid.lookup_status dengan nomor tiket dan jelaskan hasil nyata tanpa mengarang status.",
        "Jika diperlukan untuk menindaklanjuti permohonan yang sudah dikonfirmasi, gunakan ppid.reconcile_information_request; tidak ada operasi tulis dalam alur ini.",
      ].join("\n"),
      active: true,
      sortOrder: 2,
      fields: [
        { id: randomUUID(), fieldKey: "ticket_number", label: "Nomor Tiket", fieldType: "text", required: true, sortOrder: 1, validation: { minLength: 1, maxLength: 50 } },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: [
        { toolId: lookupToolId, required: true, mutation: false, requiresConfirmation: false },
        { toolId: reconcileToolId, required: false, mutation: false, requiresConfirmation: false },
      ],
      intentExamples: [
        "Saya ingin mengecek status permohonan",
        "Cek tiket PPID saya",
      ],
      outputSchema: {},
      humanHandoff: { enabled: true, reason: "Permohonan tidak ditemukan" },
      packageRevisionId: randomUUID(),
    },
    {
      id: randomUUID(),
      name: "Pengajuan Keberatan",
      description: "Membantu warga menyiapkan pengajuan keberatan kepada Atasan PPID.",
      instructions: [
        "Gunakan untuk mengajukan keberatan atas permohonan informasi yang sudah ada.",
        "Verifikasi nomor permohonan dengan ppid.lookup_status sebelum mengumpulkan data keberatan.",
        "Tampilkan ringkasan, minta persetujuan dan konfirmasi eksplisit; biarkan gate Gov Agent menjalankan ppid.create_objection hanya setelahnya.",
      ].join("\n"),
      active: true,
      sortOrder: 3,
      fields: [
        { id: randomUUID(), fieldKey: "nomor_permohonan", label: "Nomor Permohonan", fieldType: "text", required: true, sortOrder: 1, validation: { minLength: 1, maxLength: 50 } },
        { id: randomUUID(), fieldKey: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true, sortOrder: 2, validation: { minLength: 2, maxLength: 255 } },
        { id: randomUUID(), fieldKey: "email", label: "Email", fieldType: "email", required: true, sortOrder: 3, validation: { minLength: 1, maxLength: 255 } },
        { id: randomUUID(), fieldKey: "alamat", label: "Alamat", fieldType: "textarea", required: true, sortOrder: 4, validation: { minLength: 5, maxLength: 5000 } },
        { id: randomUUID(), fieldKey: "no_telpon", label: "Nomor Telepon", fieldType: "phone", required: true, sortOrder: 5, validation: { minLength: 8, maxLength: 30 } },
        { id: randomUUID(), fieldKey: "jenis_keberatan", label: "Jenis Keberatan", fieldType: "select", required: true, sortOrder: 6, validation: { options: ["Penolakan atas permintaan informasi berdasarkan alasan pengecualian", "Tidak disediakannya informasi berkala", "Tidak ditanggapinya permintaan informasi", "Permintaan informasi ditanggapi tidak sebagaimana yang diminta", "Tidak dipenuhinya permintaan informasi", "Pengenaan biaya yang tidak wajar", "Penyampaian informasi yang melebihi waktu yang diatur"] } },
        { id: randomUUID(), fieldKey: "alasan_keberatan", label: "Alasan Keberatan", fieldType: "textarea", required: true, sortOrder: 7, validation: { minLength: 10, maxLength: 20000 } },
        { id: randomUUID(), fieldKey: "kasus_posisi", label: "Kasus Posisi", fieldType: "textarea", required: true, sortOrder: 8, validation: { minLength: 10, maxLength: 20000 } },
      ],
      knowledge: [{ sourceId, required: true }],
      tools: [
        { toolId: lookupToolId, required: true, mutation: false, requiresConfirmation: false },
        { toolId: createObjectionToolId, required: true, mutation: true, requiresConfirmation: true },
      ],
      intentExamples: ["Saya ingin mengajukan keberatan", "Ajukan keberatan atas permohonan saya"],
      outputSchema: {},
      humanHandoff: { enabled: true, reason: "Keberatan gagal diproses" },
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
    id: GLOBAL_AGENT_ID,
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
    packages: skills.map((skill) => ({
      name: skill.name,
      files: [
        { path: "SKILL.md", text: createSkillMarkdownFromProjection(skill) },
        { path: "references/alur-layanan.md", text: flowReference(skill.name) },
        { path: "references/data-dan-tool.md", text: dataAndToolReference(skill.name) },
      ],
    })),
    scenarios,
    knowledgeSources: [{ sourceId, title: "PPID Regulasi" }],
    mcpConnection: { connectionId: ids.ppidAdapterConnectionId, revision: 0, toolsByName: {} },
  };
}

export function buildResolvedPpidBootstrap(input: {
  institutionId: string;
  adminId: string;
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

  const resolvedSkills = result.skills.map((skill) => ({
    ...skill,
    tools: skill.tools.map((t, toolIndex) => ({
      ...t,
      toolId: input.toolsByName[skillToolNames(skill.name)[toolIndex]] ?? t.toolId,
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
      id: GLOBAL_AGENT_ID,
      lockVersion: input.lockVersion,
      scenarios: resolvedScenarios,
    },
    skills: resolvedSkills,
    packages: result.packages,
    scenarios: resolvedScenarios,
    knowledgeSources: [{ sourceId: input.sourceId, title: "PPID Regulasi" }],
    mcpConnection: { connectionId: input.connectionId, revision: 0, toolsByName: { ...input.toolsByName } },
  };
}

const PPID_ADAPTER_TOOL_NAMES = [
  "ppid.validate_information_request",
  "ppid.create_information_request",
  "ppid.create_objection",
  "ppid.lookup_status",
  "ppid.search_public_information",
  "ppid.get_service_statistics",
  "ppid.reconcile_information_request",
] as const;

function assertPpidAdapterToolCatalog(toolsByName: Readonly<Record<string, string>>) {
  const discovered = Object.keys(toolsByName).sort();
  const expected = [...PPID_ADAPTER_TOOL_NAMES].sort();
  if (discovered.length !== expected.length || discovered.some((name, index) => name !== expected[index])) {
    throw new Error(`PPID Adapter tool verification failed: expected ${expected.join(", ")}, got ${discovered.join(", ")}`);
  }
}

function skillToolNames(name: string) {
  switch (name) {
    case "Permohonan Informasi Publik":
      return ["ppid.validate_information_request", "ppid.create_information_request"] as const;
    case "Pelacakan Status Permohonan":
      return ["ppid.lookup_status", "ppid.reconcile_information_request"] as const;
    case "Pengajuan Keberatan":
      return ["ppid.lookup_status", "ppid.create_objection"] as const;
    default:
      throw new Error(`Unknown PPID skill: ${name}`);
  }
}

function flowReference(name: string) {
  const flows: Record<string, string> = {
    "Permohonan Informasi Publik": "# Alur layanan\n\nKumpulkan data, validasi draft, tampilkan ringkasan, lalu minta persetujuan dan konfirmasi eksplisit sebelum registrasi.",
    "Pelacakan Status Permohonan": "# Alur layanan\n\nMinta nomor tiket, ambil status terbaru, dan jelaskan tindak lanjut hanya dari hasil PPID Adapter.",
    "Pengajuan Keberatan": "# Alur layanan\n\nVerifikasi permohonan awal, kumpulkan dasar keberatan, tampilkan ringkasan, lalu minta persetujuan dan konfirmasi eksplisit sebelum registrasi.",
  };
  return flows[name]!;
}

function dataAndToolReference(name: string) {
  const operations = skillToolNames(name);
  const writeOperation = operations.find((operation) => operation.startsWith("ppid.create_"));
  return [
    "# Data dan tool PPID",
    "",
    `Gunakan operasi MCP yang ditemukan dari PPID Adapter: ${operations.map((operation) => `\`${operation}\``).join(", ")}.`,
    writeOperation
      ? `\`${writeOperation}\` adalah operasi tulis. Jangan memanggilnya sebelum review, persetujuan, dan konfirmasi eksplisit; gunakan gate Gov Agent.`
      : "Alur ini hanya memakai operasi baca dan tidak melakukan pendaftaran baru.",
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
  if (error || !data) throw new Error(`Global agent lookup failed: ${error?.message ?? "not found"}`);
  return data.lock_version;
}

async function ensureKnowledgeSource(
  _supabase: ReturnType<typeof createAdminSupabase>,
  institutionId: string,
  adminId: string,
  sourcePath: string,
): Promise<string> {
  const { data: institution } = await _supabase.from("institutions").select("slug").eq("id", institutionId).maybeSingle();
  if (!institution?.slug) throw new Error("Bootstrap institution slug is unavailable.");
  const { data: existing } = await _supabase
    .from("knowledge_sources")
    .select("id")
    .eq("knowledge_space_id", "global")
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
    context: createSystemKnowledgeContext({ actorId: adminId, institutionId, institutionSlug: institution.slug }),
    title: "PPID Regulasi",
    text,
  });
  return result.sourceId;
}

async function ensurePublishedSkills(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  institutionId: string;
  institutionSlug: string;
  adminId: string;
  skills: SkillDraft[];
  packages: PpidBootstrapResult["packages"];
}) {
  const lifecycle = createSkillLifecycleService(
    createSupabaseSkillRepository(),
  );
  const scope = institutionScope({ institutionId: input.institutionId, institutionSlug: input.institutionSlug });
  const context = {
    actorId: input.adminId,
    scope,
    agentId: GLOBAL_AGENT_ID,
  };
  const publishedSkillIds: string[] = [];

  for (const [sortOrder, skill] of input.skills.entries()) {
    const legacyName = skill.name === "Permohonan Informasi Publik"
      ? "Permohonan Informasi"
      : skill.name === "Pelacakan Status Permohonan"
        ? "Pelacakan Status"
        : null;
    const { data: existingSkills, error: existingError } = await input.supabase
      .from("skills")
      .select("id,name,lock_version,publication_status")
      .eq("institution_id", input.institutionId)
      .eq("agent_id", GLOBAL_AGENT_ID)
      .in("name", legacyName ? [skill.name, legacyName] : [skill.name]);
    if (existingError) {
      throw new Error(`Skill lookup failed: ${existingError.message}`);
    }
    const existing = existingSkills?.find((candidate) => candidate.name === skill.name)
      ?? existingSkills?.[0]
      ?? null;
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

    const published = await lifecycle.publish(context, skillId, lockVersion);
    if (published.status !== "success") {
      throw new Error(`Skill publication failed: ${published.message}`);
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
  assertPpidAdapterToolCatalog(synced.toolsByName);

  const lockVersion = await loadGlobalAgentLockVersion(supabase);

  const sourceId = await ensureKnowledgeSource(supabase, institutionId, adminId, sourcePath);

  const bootstrap = buildResolvedPpidBootstrap({
    institutionId,
    adminId,
    connectionId: synced.connectionId,
    sourceId,
    toolsByName: synced.toolsByName,
    lockVersion,
  });

  await replaceRequiredScenarios({
    supabase,
    institutionId,
    agentId: GLOBAL_AGENT_ID,
    scenarios: bootstrap.agent.scenarios,
  });

  const skillIds = await ensurePublishedSkills({
    supabase,
    institutionId,
    institutionSlug: slug,
    adminId,
    skills: bootstrap.skills,
    packages: bootstrap.packages,
  });

  const live = await loadLiveGovAgent(GLOBAL_AGENT_ID, GLOBAL_AGENT_ID);
  const publishedNames = new Set(live.skills.map((skill) => skill.name));
  if (bootstrap.skills.some((skill) => !publishedNames.has(skill.name))) {
    throw new Error("Published Skill verification failed");
  }
  const liveAdapterTools = Object.fromEntries(live.tools
    .filter((tool) => tool.available && tool.connectionId === synced.connectionId)
    .map((tool) => [tool.name, tool.id]));
  assertPpidAdapterToolCatalog(liveAdapterTools);

  process.stdout.write(`${[
    `Agent: ${GLOBAL_AGENT_ID}`,
    `LockVersion: ${lockVersion}`,
    `Connection: ${synced.connectionId}`,
    `Revision: ${synced.revision}`,
    `Source: ${sourceId}`,
    `Skills: ${skillIds.join(",")}`,
  ].join("\n")}\n`);
}

if (process.argv[1]?.endsWith("bootstrap-ppid-mvp.ts")) {
  void main().catch((error) => {
    const detail = error instanceof Error
      ? error.message
      : JSON.stringify(error) ?? String(error);
    process.stderr.write(`Bootstrap failed: ${detail}\n`);
    process.exit(1);
  });
}
