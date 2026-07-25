import { createAdminSupabase } from "@/lib/supabase/admin";
import { sha256 } from "./checksum";
import type { SkillPackageFile, SkillPackageSource, SkillProjection, SkillValidationResult } from "./types";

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
};

export type StoredRevisionFile = SkillPackageFile & { storageKey: string };

const BUCKET = "skill-packages";

export function createSupabaseSkillRepository(): SkillRepository {
  const supabase = createAdminSupabase();

  return {
    async loadAgentContext(input) {
      const { data, error } = await supabase
        .from("agents")
        .select("lock_version")
        .eq("id", input.agentId)
        .eq("institution_id", input.institutionId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;

      let packageId: string | null = null;
      if (input.skillId) {
        const { data: skillData } = await supabase
          .from("skills")
          .select("package_id")
          .eq("id", input.skillId)
          .eq("institution_id", input.institutionId)
          .eq("agent_id", input.agentId)
          .maybeSingle();
        if (skillData) packageId = skillData.package_id;
      }

      return { lockVersion: data.lock_version, packageId };
    },

    async loadStudio(input) {
      const { data: agent, error: agentError } = await supabase
        .from("agents")
        .select("lock_version")
        .eq("id", input.agentId)
        .eq("institution_id", input.institutionId)
        .maybeSingle();
      if (agentError) throw agentError;
      if (!agent) return null;

      const { data: skill, error: skillError } = await supabase
        .from("skills")
        .select("id, name, description, instructions, package_id, package_revision_id")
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

      if (skill.package_revision_id) {
        const { data: revision, error: revError } = await supabase
          .from("skill_package_revisions")
          .select("source, spec_flavor, validation_status, warnings, model_name, root_checksum")
          .eq("id", skill.package_revision_id)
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
          .eq("revision_id", skill.package_revision_id)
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
      }

      return {
        agentId: input.agentId,
        skillId: skill.id,
        packageId: skill.package_id,
        revisionId: skill.package_revision_id,
        lockVersion: agent.lock_version,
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
      const { error } = await supabase.from("skill_package_uploads").insert({
        id: input.id,
        institution_id: input.institutionId,
        agent_id: input.agentId,
        skill_id: input.skillId,
        revision_id: input.revisionId,
        actor_id: input.actorId,
        expires_at: input.expiresAt,
      });
      if (error) throw error;
    },

    async loadUploadReservation(input) {
      const { data, error } = await supabase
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
    },

    async uploadObject(input) {
      const { error } = await supabase.storage.from(BUCKET).upload(input.key, input.bytes, {
        contentType: input.contentType,
        upsert: false,
      });
      if (error) throw error;
    },

    async loadStagedFile(input) {
      const { data, error } = await supabase
        .from("skill_package_upload_files")
        .select("storage_key, checksum")
        .eq("upload_id", input.uploadId)
        .eq("id", input.fileToken)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return { storageKey: data.storage_key, checksum: data.checksum };
    },

    async replaceUploadFiles(uploadId, files) {
      const { error } = await supabase.rpc("replace_skill_package_upload_files", {
        target_upload_id: uploadId,
        files: JSON.stringify(files),
      });
      if (error) throw error;
      return files.map((f) => f.id);
    },

    async commitRevision(input) {
      const { data, error } = await supabase.rpc("commit_skill_package_revision", {
        actor_id: input.actorId,
        target_institution_id: input.institutionId,
        expected_lock_version: input.expectedLockVersion,
        target_agent_id: input.agentId,
        upload_id: input.uploadId,
        skill_name: input.projection.name,
        skill_description: input.projection.description,
      });
      if (error) throw error;
      const row = data[0] as { skill_id: string; package_id: string; revision_id: string; lock_version: number };
      return {
        skillId: row.skill_id,
        packageId: row.package_id,
        revisionId: row.revision_id,
        lockVersion: row.lock_version,
      };
    },

    async duplicateSkill(input) {
      const { data, error } = await supabase.rpc("duplicate_skill_with_package", {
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
        object_keys: JSON.stringify(input.objectKeys),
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
        metadata: JSON.stringify(input.metadata),
      });
      if (error) throw error;
    },
  };
}
