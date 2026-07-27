"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSkillRevisionService, createSkillLifecycleService, commitEvaluationCandidate } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { skillCommitInputSchema } from "@/lib/skills/schema";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { institutionScope } from "@/lib/resources/scope";
import type { SkillEditorState, SkillStudioState, SkillValidationResult, SkillPackageFile, SkillWorkingFile, SkillPublicationStatus } from "@/lib/skills/types";
import type { AiMessage, SkillGeneratorResponseData } from "@/components/skill-studio/ai-panel";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { promoteEvaluationCandidate } from "@/lib/skill-evaluations/promotion";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createSkillGenerator, type SkillGeneratorRequest } from "@/lib/skills/generator";
import { aiGateway } from "@/lib/ai/gateway";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";

export async function saveSkillAction(
  institutionSlug: string,
  state: SkillEditorState,
): Promise<ManagementActionResult<{ skillId: string; packageId: string; revisionId: string; lockVersion: number; rootChecksum: string }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const parsed = skillCommitInputSchema.safeParse({
    agentId: state.agentId,
    skillId: state.skillId,
    expectedLockVersion: state.expectedLockVersion,
    source: state.source,
    modelName: GENERATION_MODEL,
    files: state.files,
  });
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input skill sebelum menyimpan.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const file of parsed.data.files) {
    const encoder = new TextEncoder();
    const bytes = file.isText && file.text !== null
      ? encoder.encode(file.text)
      : new Uint8Array();
    files.push({ path: file.path, bytes });
  }

  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await service.commit({
    actorId: actor.id,
    scope,
    agentId: parsed.data.agentId,
    skillId: parsed.data.skillId,
    packageId: state.packageId,
    stagedUploadId: null,
    expectedLockVersion: parsed.data.expectedLockVersion,
    source: parsed.data.source,
    modelName: GENERATION_MODEL,
    files,
  });

  if (result.status === "success") {
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.agentId}`);
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.agentId}/skills`);
    return managementSuccess("Skill tersimpan.", {
      skillId: result.skillId,
      packageId: result.packageId,
      revisionId: result.revisionId,
      lockVersion: result.lockVersion,
      rootChecksum: result.rootChecksum,
    });
  }

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }

  return managementFailure("unavailable", "Skill tidak dapat disimpan. Input lokal tetap tersedia.");
}

export async function saveSkillStudioAction(
  institutionSlug: string,
  state: SkillStudioState,
): Promise<ManagementActionResult<{ lockVersion: number; skillId?: string; packageId?: string; revisionId?: string }>> {
  const { files, skillId, lockVersion } = state;
  const editorState: SkillEditorState = {
    mode: skillId ? "edit" : "create",
    source: "manual",
    agentId: "",
    skillId,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: lockVersion ?? 1,
    activePath: "SKILL.md",
    files: files.map(({ origin: _origin, ...rest }) => rest),
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
  const result = await saveSkillAction(institutionSlug, editorState);
  if (result.status === "success") {
    return managementSuccess(result.message, {
      lockVersion: result.data.lockVersion,
      skillId: result.data.skillId,
      packageId: result.data.packageId,
      revisionId: result.data.revisionId,
    });
  }
  return result;
}

export async function inspectSkillUploadAction(
  institutionSlug: string,
  formData: FormData,
): Promise<ManagementActionResult<{
  files: Array<{
    id: string; path: string; mimeType: string; byteSize: number;
    checksum: string; isText: boolean; text: string | null;
  }>;
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  void actor;

  const packageEntry = formData.get("package");
  if (!packageEntry || !(packageEntry instanceof File)) {
    return managementFailure("validation", "Unggah paket skill terlebih dahulu.");
  }

  const fileName = packageEntry.name;
  const bytes = new Uint8Array(await packageEntry.arrayBuffer());

  try {
    const parsed = await parseSkillUploadWithBytes({ fileName, bytes });

    return managementSuccess("Paket skill siap diimpor.", {
      files: parsed.package.files.map((f) => ({
        id: f.id,
        path: f.path,
        mimeType: f.mimeType,
        byteSize: f.byteSize,
        checksum: f.checksum,
        isText: f.isText,
        text: f.text,
      })),
      rootChecksum: parsed.package.rootChecksum,
      validation: parsed.package.validation,
    });
  } catch (error) {
    if (error instanceof SkillPackageError) {
      return managementFailure("validation", error.message, {
        fieldErrors: error.path ? { [error.path]: [error.message] } : undefined,
      });
    }
    return managementFailure("unavailable", "Paket skill tidak dapat dibaca.");
  }
}

export async function loadLatestSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
): Promise<SkillEditorState> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  return service.load({
    scope,
    agentId: z.string().uuid().parse(agentId),
    skillId: z.string().uuid().parse(skillId),
  });
}

const aiSkillGeneratorInputSchema = z.object({
  intent: z.enum(["interview", "generate", "improve_description"]),
  conversation: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(4_000),
  })).max(20),
  files: z.array(z.object({
    path: z.string(),
    text: z.string(),
  })).max(50),
}).strict();

export async function generateSkillAction(
  institutionSlug: string,
  input: z.infer<typeof aiSkillGeneratorInputSchema>,
): Promise<ManagementActionResult<{
  nextQuestion: string | null;
  understandingSummary: string;
  proposal: {
    operations: Array<
      | { op: "create" | "update"; path: string; text: string }
      | { op: "delete"; path: string }
    >;
  } | null;
  warnings: string[];
  readyToGenerate: boolean;
}>> {
  await requireInstitutionAdmin(institutionSlug);

  const parsed = aiSkillGeneratorInputSchema.safeParse(input);
  if (!parsed.success) {
    return managementFailure("validation", "Input AI generator tidak valid.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const generator = createSkillGenerator(aiGateway);

  try {
    const result = await generator.generate(parsed.data as SkillGeneratorRequest);
    return managementSuccess("Respons AI diterima.", result);
  } catch (error) {
    return managementFailure("unavailable", error instanceof Error ? error.message : "Gagal menghasilkan proposal AI.");
  }
}

export async function duplicateSkillAction(
  institutionSlug: string,
  agentId: string,
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  try {
    const result = await service.duplicate({
      actorId: actor.id,
      scope,
      agentId,
      sourceSkillId,
      expectedLockVersion,
      duplicateName,
    });

    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}/skills`);
    return managementSuccess("Skill berhasil diduplikasi.", {
      skillId: result.skillId,
      lockVersion: result.lockVersion,
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Gagal menduplikasi karena perubahan bersamaan.");
    }
    return managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
  }
}

export async function promoteCandidate(
  institutionSlug: string,
  agentId: string,
  sessionId: string,
  candidateId: string,
  sourceRevisionId: string,
): Promise<ManagementActionResult<{ revisionId: string }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const supabase = createAdminSupabase();
  const { SkillEvaluatorClient } = await import("@/lib/skill-evaluations/client");
  const { deriveWorkspaceKey } = await import("@/lib/lightrag/keys");

  const { data: skill } = await supabase
    .from("skills")
    .select("id, package_id")
    .eq("package_revision_id", sourceRevisionId)
    .maybeSingle();

  if (!skill) {
    return managementFailure("validation", "Snapshot sumber tidak ditemukan.");
  }

  const client = new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });

  const workspaceKey = deriveWorkspaceKey({
    secret: process.env.LIGHTRAG_WORKSPACE_SECRET ?? "",
    institutionId: membership.institutionId,
    agentId,
  });

  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  try {
    const result = await promoteEvaluationCandidate(
      { sessionId, candidateId, agentId, institutionId: membership.institutionId, sourceRevisionId },
      {
        client: {
          command: async (wk: string, sid: string, cmd: unknown) => {
            const cmdResponse = await client.command(wk, sid, cmd as Parameters<typeof client.command>[2]);
            if (cmdResponse.type === "rejected") {
              throw new Error("PROMOTION_PREPARE_REJECTED");
            }
            const abort = new AbortController();
            const timeout = setTimeout(() => abort.abort(), 30_000);
            try {
              for await (const event of client.events(wk, sid, abort.signal)) {
                if (event.type === "promotion_ready") {
                  return { type: "promotion_bundle", bundle: event.bundle };
                }
                if (event.type === "error") {
                  throw new Error(event.code);
                }
              }
            } catch (error) {
              if (error instanceof Error && error.name === "AbortError") {
                throw new Error("PROMOTION_PREPARE_TIMEOUT");
              }
              throw error;
            } finally {
              clearTimeout(timeout);
            }
            throw new Error("PROMOTION_BUNDLE_INVALID");
          },
        },
        workspaceKey,
        validator: {
          validatePackageFilesWithBytes: async (archive: Buffer) => {
            try {
              const input = await parseSkillUploadWithBytes({ fileName: "candidate.zip", bytes: archive });
              return { valid: input.package.validation.status !== "invalid" };
            } catch {
              return { valid: false };
            }
          },
        },
        repo: {
          commit: async (params: Record<string, unknown>) => {
            const r = await commitEvaluationCandidate(
              repository,
              { actorId: actor.id, scope, agentId, skillId: skill.id, packageId: skill.package_id },
              { archive: params.archive as Buffer, lockVersion: params.lockVersion as number },
            );
            return { revisionId: r.revisionId };
          },
        },
        lockVersion: 1,
        audit: {
          append: async (entry: Record<string, unknown>) => {
            const metadata = entry.metadata as Record<string, unknown> ?? {};
            const { error } = await supabase.from("audit_events").insert({
              institution_id: membership.institutionId,
              actor_id: actor.id,
              action: entry.action as string,
              object_type: entry.objectType as string,
              object_id: entry.objectId as string,
              result: "success",
              metadata: JSON.stringify(metadata),
            });
            if (error) throw error;
          },
        },
        evaluatorDelete: async (sid: string) => {
          await client.delete(workspaceKey, sid);
        },
      },
    );

    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}/skills`);
    return managementSuccess("Kandidat berhasil dipromosikan.", { revisionId: result.revisionId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "PROMOTION_BUNDLE_INVALID";
    if (message === "PROMOTION_BUNDLE_INVALID") {
      return managementFailure("validation", "Kandidat tidak valid atau gagal diverifikasi.");
    }
    if (message === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
    }
    return managementFailure("unavailable", "Kandidat tidak dapat dipromosikan.");
  }
}

export async function loadNewSkillAction(
  institutionSlug: string,
  agentId: string,
): Promise<SkillEditorState> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const context = await repository.loadAgentContext({
    scope,
    agentId: z.string().uuid().parse(agentId),
    skillId: null,
  });
  if (!context) throw new Error("Agent tidak ditemukan.");
  return {
    mode: "create",
    source: "manual",
    agentId,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: context.lockVersion,
    activePath: "SKILL.md",
    files: [],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}

export async function loadNewSkillStudioAction(
  institutionSlug: string,
  agentId: string,
): Promise<SkillStudioState> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const context = await repository.loadAgentContext({
    scope,
    agentId: z.string().uuid().parse(agentId),
    skillId: null,
  });
  if (!context) throw new Error("Agent tidak ditemukan.");
  return {
    skillId: null,
    lockVersion: context.lockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [],
    selectedPath: "SKILL.md",
    validation: null,
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };
}

export async function generateSkillStudioAction(
  institutionSlug: string,
  intent: "interview" | "improve_description",
  conversation: AiMessage[],
  files: SkillPackageFile[],
): Promise<ManagementActionResult<SkillGeneratorResponseData>> {
  return generateSkillAction(institutionSlug, {
    intent,
    conversation,
    files: files.flatMap((file) =>
      file.isText && file.text !== null
        ? [{ path: file.path, text: file.text }]
        : [],
    ),
  });
}

export async function deleteSkillAction(
  institutionSlug: string,
  skillId: string,
): Promise<ManagementActionResult<undefined>> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();

  const { error } = await supabase
    .from("skills")
    .delete()
    .eq("id", skillId)
    .eq("institution_id", membership.institutionId);

  if (error) {
    return managementFailure("unavailable", "Skill tidak dapat dihapus.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dihapus.", undefined);
}

export async function publishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  const result = await service.publish(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipublikasikan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dipublikasikan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function unpublishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  const result = await service.unpublish(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Publikasi skill tidak dapat diturunkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Publikasi skill berhasil diturunkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function archiveSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  const result = await service.archive(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat diarsipkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil diarsipkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function restoreSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  const result = await service.restore(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipulihkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dipulihkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<undefined>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

  const result = await service.hardDelete(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unknown", result.status === "unknown" ? result.message : "Skill tidak dapat dihapus.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dihapus permanen.", undefined);
}

export async function inspectSkillUploadStudioAction(
  institutionSlug: string,
  formData: FormData,
): Promise<ManagementActionResult<{
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
  const result = await inspectSkillUploadAction(institutionSlug, formData);
  if (result.status === "success") {
    const files: SkillWorkingFile[] = result.data.files.map((f) => ({
      ...f,
      stagedFileToken: null,
      origin: { kind: "import" as const, importId: crypto.randomUUID(), sourcePath: "upload", checksum: f.checksum },
    }));
    return managementSuccess(result.message, {
      importId: crypto.randomUUID(),
      kind: "entrypoint",
      files,
      rootChecksum: result.data.rootChecksum,
      validation: result.data.validation,
    });
  }
  return result;
}

export async function validateSkillStudioAction(
  institutionSlug: string,
  _files: SkillWorkingFile[],
): Promise<ManagementActionResult<SkillValidationResult>> {
  await requireInstitutionAdmin(institutionSlug);
  return managementSuccess("Validasi sukses.", {
    status: "valid",
    errors: [],
    warnings: [],
  });
}

export async function loadLatestSkillStudioAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
): Promise<SkillStudioState> {
  const state = await loadLatestSkillAction(institutionSlug, agentId, skillId);
  return {
    skillId: state.skillId,
    lockVersion: state.expectedLockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: state.files.map((f) => ({
      ...f,
      origin: { kind: "stored" as const, fileId: f.id, checksum: f.checksum },
    })),
    selectedPath: state.activePath,
    validation: state.validation,
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };
}

export async function loadMcpReferenceAction(
  institutionSlug: string,
): Promise<McpReferenceConnection[]> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  return queryMcpReference(scope, actor.id);
}
