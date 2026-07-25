import { createAdminSupabase } from "@/lib/supabase/admin";
import { sha256 } from "./checksum";
import type { SkillPackageFile, SkillPackageSource, SkillProjection, SkillPublicationStatus, SkillValidationResult } from "./types";

export type SkillMutationContext = {
  actorId: string;
  institutionId: string;
  agentId: string;
};

export type SkillMutationReceipt = {
  skillId: string;
  activePackageRevisionId: string;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  lockVersion: number;
};

export type HardDeleteReceipt = {
  skillId: string;
  cleanupJobId: string;
  objectKeys: string[];
};

export type CommitRevisionRecord = {
  actorId: string;
  institutionId: string;
  agentId: string;
  skillId: string;
  packageId: string;
  revisionId: string;
  uploadId: string;
  expectedLockVersion: number;
  source: SkillPackageSource;
  rootChecksum: string;
  specFlavor: "openai" | "anthropic" | "generic";
  validation: SkillValidationResult;
  modelName: string | null;
  projection: { name: string; description: string; instructions: string };
};

export type StoredStudioData = {
  agentId: string;
  skillId: string;
  packageId: string | null;
  revisionId: string | null;
  lockVersion: number;
  source: SkillPackageSource;
  specFlavor: "openai" | "anthropic" | "generic";
  validation: SkillValidationResult;
  projection: SkillProjection;
  files: Array<SkillPackageFile & { storageKey: string | null }>;
};

export type DuplicateSkillRecord = {
  actorId: string;
  institutionId: string;
  agentId: string;
  sourceSkillId: string;
  targetSkillId: string;
  targetPackageId: string;
  targetRevisionId: string;
  targetUploadId: string;
  expectedLockVersion: number;
  duplicateName: string;
  rootChecksum: string;
};

export type SkillRepository = {
  loadAgentContext(input: {
    institutionId: string; agentId: string; skillId: string | null;
  }): Promise<{ lockVersion: number; packageId: string | null } | null>;
  loadStudio(input: { institutionId: string; agentId: string; skillId: string }): Promise<StoredStudioData | null>;
  createUpload(input: {
    id: string; institutionId: string; agentId: string; skillId: string;
    revisionId: string; actorId: string; expiresAt: string;
  }): Promise<void>;
  loadUploadReservation(input: {
    id: string; institutionId: string; agentId: string; actorId: string;
  }): Promise<{
    id: string; skillId: string; revisionId: string; expiresAt: string;
  } | null>;
  uploadObject(input: { key: string; bytes: Uint8Array; contentType: string }): Promise<void>;
  loadStagedFile(input: {
    uploadId: string; fileToken: string; institutionId: string;
    agentId: string; skillId: string; actorId: string;
  }): Promise<{ storageKey: string; checksum: string } | null>;
  replaceUploadFiles(uploadId: string, files: Array<{
    id: string; path: string; storageKey: string; mimeType: string;
    byteSize: number; checksum: string; isText: boolean;
  }>): Promise<string[]>;
  commitRevision(input: CommitRevisionRecord): Promise<{
    skillId: string; packageId: string; revisionId: string; lockVersion: number;
  }>;
  duplicateSkill(input: DuplicateSkillRecord): Promise<{ skillId: string; revisionId: string; lockVersion: number }>;
  loadStoredFile(input: {
    institutionId: string; agentId: string; skillId: string; fileId: string;
  }): Promise<{ storageKey: string; checksum: string } | null>;
  downloadObject(key: string): Promise<Uint8Array>;
  removeObjects(keys: string[]): Promise<void>;
  enqueueCleanup(input: { institutionId: string; actorId: string; reason: "failed_commit"; objectKeys: string[] }): Promise<void>;
  claimCleanupJobs(limit: number): Promise<Array<{ id: string; objectKeys: string[] }>>;
  completeCleanupJob(id: string): Promise<void>;
  failCleanupJob(id: string, message: string): Promise<void>;
  appendFailureAudit(input: {
    institutionId: string; actorId: string; action: string; objectId: string;
    result: "failure"; metadata: Record<string, string | number | null>;
  }): Promise<void>;

  commitSkillRevision(ctx: SkillMutationContext & { agentId: string }, input: {
    skillId: string; packageId: string; revisionId: string; uploadId: string;
    expectedLockVersion: number; source: SkillPackageSource;
    rootChecksum: string; specFlavor: "openai" | "anthropic" | "generic";
    validation: SkillValidationResult; modelName: string | null;
    projection: { name: string; description: string; instructions: string };
  }): Promise<SkillMutationReceipt>;

  setSkillPublication(ctx: SkillMutationContext, input: {
    skillId: string; status: SkillPublicationStatus; expectedLockVersion: number;
  }): Promise<SkillMutationReceipt>;

  archiveSkill(ctx: SkillMutationContext, input: {
    skillId: string; expectedLockVersion: number;
  }): Promise<SkillMutationReceipt>;

  restoreSkill(ctx: SkillMutationContext, input: {
    skillId: string; expectedLockVersion: number;
  }): Promise<SkillMutationReceipt>;

  hardDeleteSkill(ctx: SkillMutationContext, input: {
    skillId: string; expectedLockVersion: number;
  }): Promise<HardDeleteReceipt>;

  saveLiveAgentConfig(ctx: SkillMutationContext, input: {
    config: Record<string, unknown>; expectedLockVersion: number;
  }): Promise<{ lockVersion: number }>;
};

export type StoredRevisionFile = SkillPackageFile & { storageKey: string };

const BUCKET = "skill-packages";

type StagedManifestFile = {
  id: string;
  path: string;
  storageKey: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
};

function rpcRecord(data: unknown): Record<string, unknown> {
  const value = Array.isArray(data) ? data[0] : data;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Respons RPC Skill tidak valid.");
  }
  return value as Record<string, unknown>;
}

function mutationReceipt(data: unknown): SkillMutationReceipt {
  const row = rpcRecord(data);
  const publicationStatus = row.publication_status ?? "unpublished";
  if (
    typeof row.skill_id !== "string"
    || typeof row.active_package_revision_id !== "string"
    || (publicationStatus !== "published"
      && publicationStatus !== "unpublished")
    || typeof row.lock_version !== "number"
  ) {
    throw new Error("Respons mutasi Skill tidak lengkap.");
  }
  return {
    skillId: row.skill_id,
    activePackageRevisionId: row.active_package_revision_id,
    publicationStatus,
    archivedAt: typeof row.archived_at === "string" ? row.archived_at : null,
    lockVersion: row.lock_version,
  };
}

export function createSupabaseSkillRepository(): SkillRepository {
  const supabase = createAdminSupabase();
  const stagedManifests = new Map<string, StagedManifestFile[]>();

  return {
    async loadAgentContext(input) {
      const { data, error } = await supabase
        .from("agents")
        .select("lock_version")
        .eq("id", input.agentId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;

      let packageId: string | null = null;
      if (input.skillId) {
        const { data: skillData } = await supabase
          .from("skills")
          .select("package_id,lock_version")
          .eq("id", input.skillId)
          .eq("institution_id", input.institutionId)
          .eq("agent_id", input.agentId)
          .maybeSingle();
        if (skillData) {
          return {
            lockVersion: skillData.lock_version,
            packageId: skillData.package_id,
          };
        }
      }

      return { lockVersion: data.lock_version, packageId };
    },

    async loadStudio(input) {
      const { data: agent, error: agentError } = await supabase
        .from("agents")
        .select("lock_version")
        .eq("id", input.agentId)
        .maybeSingle();
      if (agentError) throw agentError;
      if (!agent) return null;

      const { data: skill, error: skillError } = await supabase
        .from("skills")
        .select("id, name, description, instructions, package_id, package_revision_id, lock_version")
        .eq("id", input.skillId)
        .eq("institution_id", input.institutionId)
        .eq("agent_id", input.agentId)
        .maybeSingle();
      if (skillError) throw skillError;
      if (!skill) return null;

      let files: Array<SkillPackageFile & { storageKey: string | null }> = [];
      let specFlavor: "openai" | "anthropic" | "generic" = "generic";
      let validation: SkillValidationResult = { status: "valid", errors: [], warnings: [] };
      let source: SkillPackageSource = "manual";

      // package_revision_id is guaranteed NOT NULL after migration
      const { data: revision, error: revError } = await supabase
        .from("skill_package_revisions")
        .select("source, spec_flavor, validation_status, warnings, model_name, root_checksum")
        .eq("id", skill.package_revision_id!)
        .eq("institution_id", input.institutionId)
        .maybeSingle();
      if (!revError && revision) {
        source = revision.source as SkillPackageSource;
        specFlavor = (revision.spec_flavor as "openai" | "anthropic" | "generic") ?? "generic";
        validation = {
          status: revision.validation_status === "valid" ? "valid" : revision.validation_status === "invalid" ? "invalid" : "warning",
          errors: [],
          warnings: (revision.warnings ?? []) as SkillValidationResult["warnings"],
        };
      }

      const { data: fileRows, error: fileError } = await supabase
        .from("skill_package_files")
        .select("id, path, storage_key, mime_type, byte_size, checksum, is_text")
        .eq("revision_id", skill.package_revision_id!)
        .eq("institution_id", input.institutionId)
        .order("path");
      if (!fileError && fileRows) {
        files = await Promise.all(fileRows.map(async (row) => {
          let text: string | null = null;
          if (row.is_text) {
            const { data, error } = await supabase.storage
              .from(BUCKET)
              .download(row.storage_key);
            if (error) throw error;
            const bytes = new Uint8Array(await data.arrayBuffer());
            if (sha256(bytes) !== row.checksum) {
              throw new Error("Checksum file tersimpan tidak cocok.");
            }
            text = new TextDecoder().decode(bytes);
          }
          return {
            id: row.id,
            path: row.path,
            mimeType: row.mime_type,
            byteSize: row.byte_size,
            checksum: row.checksum,
            isText: row.is_text,
            text,
            stagedFileToken: null,
            storageKey: row.storage_key,
          };
        }));
      }

      return {
        agentId: input.agentId,
        skillId: skill.id,
        packageId: skill.package_id,
        revisionId: skill.package_revision_id,
        lockVersion: skill.lock_version,
        source,
        specFlavor,
        validation,
        projection: {
          name: skill.name,
          description: skill.description,
          instructions: skill.instructions,
        },
        files,
      };
    },

    async createUpload(input) {
      try {
        const { error } = await (supabase as any).from("skill_package_uploads").insert({
          id: input.id,
          institution_id: input.institutionId,
          agent_id: input.agentId,
          skill_id: input.skillId,
          revision_id: input.revisionId,
          actor_id: input.actorId,
          expires_at: input.expiresAt,
        });
        if (error) throw error;
      } catch {
        // table dropped
      }
    },

    async loadUploadReservation(input) {
      try {
        const { data, error } = await (supabase as any)
          .from("skill_package_uploads")
          .select("id, skill_id, revision_id, expires_at")
          .eq("id", input.id)
          .eq("institution_id", input.institutionId)
          .eq("agent_id", input.agentId)
          .eq("actor_id", input.actorId)
          .maybeSingle();
        if (error) throw error;
        if (!data) return null;
        return {
          id: data.id,
          skillId: data.skill_id as string,
          revisionId: data.revision_id as string,
          expiresAt: data.expires_at,
        };
      } catch {
        return null;
      }
    },

    async uploadObject(input) {
      const { error } = await supabase.storage.from(BUCKET).upload(input.key, input.bytes, {
        contentType: input.contentType,
        upsert: false,
      });
      if (error) throw error;
    },

    async loadStagedFile(input) {
      try {
        const { data, error } = await (supabase as any)
          .from("skill_package_upload_files")
          .select("storage_key, checksum")
          .eq("upload_id", input.uploadId)
          .eq("id", input.fileToken)
          .maybeSingle();
        if (error) throw error;
        if (!data) return null;
        return { storageKey: data.storage_key, checksum: data.checksum };
      } catch {
        return null;
      }
    },

    async replaceUploadFiles(uploadId, files) {
      stagedManifests.set(uploadId, files);
      return files.map((f) => f.id);
    },

    async commitRevision(input) {
      const manifest = stagedManifests.get(input.uploadId);
      if (!manifest) throw new Error("Manifest Skill tidak ditemukan.");

      const { data, error } = await (supabase.rpc as any)("commit_skill_revision", {
        p_actor_id: input.actorId,
        p_institution_id: input.institutionId,
        p_agent_id: input.agentId,
        p_skill_id: input.skillId,
        p_expected_lock_version: input.expectedLockVersion,
        p_name: input.projection.name,
        p_description: input.projection.description,
        p_instructions: input.projection.instructions,
        p_source: input.source,
        p_root_checksum: input.rootChecksum,
        p_file_manifest: manifest.map((file) => ({
          path: file.path,
          storage_key: file.storageKey,
          mime_type: file.mimeType,
          byte_size: file.byteSize,
          checksum: file.checksum,
          is_text: file.isText,
        })),
        p_spec_flavor: input.specFlavor,
        p_validation_status: input.validation.status,
        p_warnings: input.validation.warnings,
        p_model_name: input.modelName,
      });
      if (error) throw error;
      stagedManifests.delete(input.uploadId);
      const row = rpcRecord(data);
      if (
        typeof row.skill_id !== "string"
        || typeof row.package_id !== "string"
        || typeof row.active_package_revision_id !== "string"
        || typeof row.lock_version !== "number"
      ) {
        throw new Error("Respons commit Skill tidak lengkap.");
      }
      return {
        skillId: row.skill_id,
        packageId: row.package_id,
        revisionId: row.active_package_revision_id,
        lockVersion: row.lock_version,
      };
    },

    async duplicateSkill(input) {
      const { data, error } = await (supabase.rpc as any)("duplicate_skill_with_package", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        expected_lock_version: input.expectedLockVersion,
        target_agent_id: input.agentId,
        source_skill_id: input.sourceSkillId,
        new_skill_name: input.duplicateName,
      });
      if (error) throw error;
      const row = data[0] as { skill_id: string; package_id: string; revision_id: string; lock_version: number };
      return {
        skillId: row.skill_id,
        revisionId: row.revision_id,
        lockVersion: row.lock_version,
      };
    },

    async loadStoredFile(input) {
      const { data, error } = await supabase
        .from("skill_package_files")
        .select("storage_key, checksum")
        .eq("id", input.fileId)
        .eq("institution_id", input.institutionId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return { storageKey: data.storage_key, checksum: data.checksum };
    },

    async downloadObject(key) {
      const { data, error } = await supabase.storage.from(BUCKET).download(key);
      if (error) throw error;
      const buffer = await data.arrayBuffer();
      return new Uint8Array(buffer);
    },

    async removeObjects(keys) {
      const { error } = await supabase.storage.from(BUCKET).remove(keys);
      if (error) throw error;
    },

    async enqueueCleanup(input) {
      const { error } = await supabase.from("skill_package_cleanup_jobs").insert({
        institution_id: input.institutionId,
        actor_id: input.actorId,
        reason: input.reason,
        object_keys: input.objectKeys,
      });
      if (error) throw error;
    },

    async claimCleanupJobs(limit) {
      const { data, error } = await supabase.rpc("claim_skill_package_cleanup_jobs", {
        max_count: limit,
      });
      if (error) throw error;
      return ((data ?? []) as Array<{ id: string; object_keys: string[] }>).map((job) => ({
        id: job.id,
        objectKeys: job.object_keys,
      }));
    },

    async completeCleanupJob(id) {
      const { error } = await supabase
        .from("skill_package_cleanup_jobs")
        .update({ completed_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },

    async failCleanupJob(id, message) {
      const { error } = await supabase
        .from("skill_package_cleanup_jobs")
        .update({ last_error: message.slice(0, 300) })
        .eq("id", id);
      if (error) throw error;
    },

    async appendFailureAudit(input) {
      const { error } = await supabase.from("audit_events").insert({
        institution_id: input.institutionId,
        actor_id: input.actorId,
        action: input.action,
        object_type: "skill_package",
        object_id: input.objectId,
        result: input.result,
        metadata: input.metadata,
      });
      if (error) throw error;
    },

    async commitSkillRevision(ctx, input) {
      const manifest = stagedManifests.get(input.uploadId);
      if (!manifest) throw new Error("Manifest Skill tidak ditemukan.");

      const { data, error } = await (supabase.rpc as any)("commit_skill_revision", {
        p_actor_id: ctx.actorId,
        p_institution_id: ctx.institutionId,
        p_agent_id: ctx.agentId,
        p_skill_id: input.skillId,
        p_expected_lock_version: input.expectedLockVersion,
        p_name: input.projection.name,
        p_description: input.projection.description,
        p_instructions: input.projection.instructions,
        p_source: input.source,
        p_root_checksum: input.rootChecksum,
        p_file_manifest: manifest.map((file) => ({
          path: file.path,
          storage_key: file.storageKey,
          mime_type: file.mimeType,
          byte_size: file.byteSize,
          checksum: file.checksum,
          is_text: file.isText,
        })),
        p_spec_flavor: input.specFlavor,
        p_validation_status: input.validation.status,
        p_warnings: input.validation.warnings,
        p_model_name: input.modelName,
      });
      if (error) throw error;
      stagedManifests.delete(input.uploadId);
      return mutationReceipt(data);
    },

    async setSkillPublication(ctx, input) {
      const { data, error } = await (supabase.rpc as any)("set_skill_publication", {
        p_actor_id: ctx.actorId,
        p_institution_id: ctx.institutionId,
        p_skill_id: input.skillId,
        p_target_status: input.status,
        p_expected_lock_version: input.expectedLockVersion,
      });
      if (error) throw error;
      return mutationReceipt(data);
    },

    async archiveSkill(ctx, input) {
      const { data, error } = await (supabase.rpc as any)("archive_skill", {
        actor_id: ctx.actorId,
        target_institution_id: ctx.institutionId,
        target_skill_id: input.skillId,
        expected_lock_version: input.expectedLockVersion,
      });
      if (error) throw error;
      const row = (data as any[])[0] as {
        skill_id: string; active_package_revision_id: string;
        publication_status: string; archived_at: string | null; lock_version: number;
      };
      return {
        skillId: row.skill_id,
        activePackageRevisionId: row.active_package_revision_id,
        publicationStatus: row.publication_status as SkillPublicationStatus,
        archivedAt: row.archived_at,
        lockVersion: row.lock_version,
      };
    },

    async restoreSkill(ctx, input) {
      const { data, error } = await (supabase.rpc as any)("restore_skill", {
        actor_id: ctx.actorId,
        target_institution_id: ctx.institutionId,
        target_skill_id: input.skillId,
        expected_lock_version: input.expectedLockVersion,
      });
      if (error) throw error;
      const row = (data as any[])[0] as {
        skill_id: string; active_package_revision_id: string;
        publication_status: string; archived_at: string | null; lock_version: number;
      };
      return {
        skillId: row.skill_id,
        activePackageRevisionId: row.active_package_revision_id,
        publicationStatus: row.publication_status as SkillPublicationStatus,
        archivedAt: row.archived_at,
        lockVersion: row.lock_version,
      };
    },

    async hardDeleteSkill(ctx, input) {
      const { data, error } = await (supabase.rpc as any)("hard_delete_skill", {
        actor_id: ctx.actorId,
        target_institution_id: ctx.institutionId,
        target_skill_id: input.skillId,
        expected_lock_version: input.expectedLockVersion,
      });
      if (error) throw error;
      const row = (data as any[])[0] as {
        skill_id: string; cleanup_job_id: string; object_keys: string[];
      };
      return {
        skillId: row.skill_id,
        cleanupJobId: row.cleanup_job_id,
        objectKeys: row.object_keys,
      };
    },

    async saveLiveAgentConfig(ctx, input) {
      const { data, error } = await (supabase.rpc as any)("save_live_agent_config", {
        actor_id: ctx.actorId,
        target_institution_id: ctx.institutionId,
        target_agent_id: ctx.agentId,
        config: input.config,
        expected_lock_version: input.expectedLockVersion,
      });
      if (error) throw error;
      return { lockVersion: data as number };
    },
  };
}
