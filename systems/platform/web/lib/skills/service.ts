import { randomUUID } from "node:crypto";
import { sha256, rootChecksum } from "./checksum";
import type { GenerationModel } from "@/lib/ai/types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createSkillMarkdownFromProjection, normalizeSkillName } from "./skill-md";
import { exportSkillPackage } from "./exporter";
import { projectSkillMarkdown, parseSkillMarkdown } from "./skill-md";
import { skillStorageKey, type ResourceScope, type SkillMutationContext } from "@/lib/resources/scope";
import type { SkillRepository } from "./repository";
import type { SkillCommitResult, SkillEditorState, SkillPackageSource, SkillPublicationStatus, SkillSystemRole } from "./types";
import type { SkillValidationResult } from "./types";
import { SkillPackageError } from "./errors";
import { validatePackageFilesWithBytes } from "./validator";

type CommitInput = {
  actorId: string;
  scope: ResourceScope;
  agentId: string;
  skillId: string | null;
  packageId: string | null;
  stagedUploadId?: string | null;
  expectedLockVersion: number;
  source: SkillPackageSource;
  modelName: GenerationModel | null;
  files: Array<{ path: string; bytes: Uint8Array }>;
};

function isConflict(error: unknown) {
  return Boolean(error && typeof error === "object" && (
    (error as { code?: string }).code === "40001"
    || (error as { message?: string }).message === "EDIT_CONFLICT"
  ));
}

function sanitizeErrorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  const candidate = error as { code?: string; message?: string };
  if (candidate.code === "40001") return "EDIT_CONFLICT";
  if (candidate.message === "EDIT_CONFLICT") return "EDIT_CONFLICT";
  if (candidate.code) return candidate.code;
  return "INTERNAL";
}

function packageValidationFailure(error: unknown): SkillCommitResult {
  const issue = {
    code: error instanceof SkillPackageError ? error.code : "SKILL_PACKAGE_INVALID",
    message: error instanceof Error ? error.message : "Paket skill tidak valid.",
    path: error instanceof SkillPackageError ? error.path : null,
  };
  const validation: SkillValidationResult = {
    status: "invalid",
    errors: [issue],
    warnings: [],
  };
  return { status: "validation", message: issue.message, validation };
}

type CommitPreparedInput = {
  actorId: string;
  scope: ResourceScope;
  agentId: string;
  skillId: string | null;
  packageId: string | null;
  stagedUploadId: string;
  expectedLockVersion: number;
  source: SkillPackageSource;
  modelName: GenerationModel | null;
  files: Array<{ id: string; path: string; bytes: Uint8Array; stagedFileToken?: string | null }>;
};

export function createSkillRevisionService(repository: SkillRepository) {
  const service = {
    async commit(input: CommitInput): Promise<SkillCommitResult> {
      const scope = input.scope;
      const agentId = input.agentId;

      if (agentId !== GLOBAL_AGENT_ID) {
        return {
          status: "validation",
          message: "Skill target tidak valid.",
        };
      }

      const rawFiles = input.files.map((f) => ({ id: randomUUID(), path: f.path, bytes: f.bytes }));
      let validated: ReturnType<typeof validatePackageFilesWithBytes>;
      try {
        validated = validatePackageFilesWithBytes(rawFiles);
      } catch (error) {
        return packageValidationFailure(error);
      }

      const skillFile = validated.package.files.find((f) => f.path === "SKILL.md")!;
      let projection: ReturnType<typeof projectSkillMarkdown>;
      try {
        projection = projectSkillMarkdown(skillFile.text!);
      } catch (error) {
        return packageValidationFailure(error);
      }

      const skillId = input.skillId ?? randomUUID();
      const revisionId = randomUUID();
      const uploadId = input.stagedUploadId ?? randomUUID();

      const uploadedKeys: string[] = [];
      const checksumToKey = new Map<string, string>();

      try {
        if (!input.stagedUploadId) {
          const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
          await repository.createUpload({
            id: uploadId,
            scope,
            agentId,
            skillId,
            revisionId,
            actorId: input.actorId,
            expiresAt,
          });
        }

        const fileEntries: Array<{
          id: string; path: string; storageKey: string; mimeType: string;
          byteSize: number; checksum: string; isText: boolean;
        }> = [];

        for (const file of validated.package.files) {
          const fileId = file.id;
          const existingKey = checksumToKey.get(file.checksum);
          let storageKey: string;

          if (existingKey) {
            storageKey = existingKey;
          } else {
            storageKey = skillStorageKey(scope, { skillId, revisionId, fileChecksum: file.checksum });
            const bytes = validated.bytesByPath.get(file.path)!;
            await repository.uploadObject({
              key: storageKey,
              bytes,
              contentType: file.mimeType,
            });
            uploadedKeys.push(storageKey);
            checksumToKey.set(file.checksum, storageKey);
          }

          fileEntries.push({
            id: fileId,
            path: file.path,
            storageKey,
            mimeType: file.mimeType,
            byteSize: file.byteSize,
            checksum: file.checksum,
            isText: file.isText,
          });
        }

        await repository.replaceUploadFiles(uploadId, fileEntries);

        const result = await repository.commitSkillRevision(
          {
            actorId: input.actorId,
            scope,
            agentId,
          },
          {
            skillId,
            packageId: input.packageId ?? skillId,
            revisionId,
            uploadId,
            expectedLockVersion: input.expectedLockVersion,
            source: input.source,
            rootChecksum: validated.package.rootChecksum,
            specFlavor: validated.package.specFlavor,
            validation: validated.package.validation,
            modelName: input.modelName,
            projection,
          },
        );

        return { status: "success", ...result, rootChecksum: validated.package.rootChecksum };
      } catch (error) {
        if (isConflict(error)) {
          return {
            status: "conflict",
            message: "Skill telah diubah oleh pengguna lain.",
          };
        }

        try {
          if (uploadedKeys.length > 0) {
            await repository.removeObjects(uploadedKeys);
          }
        } catch { /* cleanup failures are non-fatal */ }

        await repository.appendFailureAudit({
          scope,
          actorId: input.actorId,
          action: "skill_package.commit",
          objectId: input.skillId ?? skillId,
          result: "failure",
          metadata: {
            error: sanitizeErrorCode(error),
          },
        });

        return {
          status: "unavailable",
          message: "Layanan tidak tersedia.",
        };
      }
    },

    async commitPrepared(input: CommitPreparedInput): Promise<SkillCommitResult> {
      const rawFiles = input.files.map((f) => ({ id: f.id, path: f.path, bytes: f.bytes }));
      const validated = validatePackageFilesWithBytes(rawFiles);

      const skillFile = validated.package.files.find((f) => f.path === "SKILL.md")!;
      if (!skillFile || !skillFile.text) {
        return { status: "validation", message: "SKILL.md tidak valid.", validation: validated.package.validation };
      }
      const projection = projectSkillMarkdown(skillFile.text);

      const skillId = input.skillId ?? randomUUID();
      const revisionId = randomUUID();

      const uploadedKeys: string[] = [];
      const checksumToKey = new Map<string, string>();

      try {
        const fileEntries: Array<{
          id: string; path: string; storageKey: string; mimeType: string;
          byteSize: number; checksum: string; isText: boolean;
        }> = [];

        for (const file of validated.package.files) {
          const rawFile = input.files.find((f) => f.id === file.id);
          const bytes = validated.bytesByPath.get(file.path)!;

          let storageKey: string;
          if (rawFile?.stagedFileToken) {
            const staged = await repository.loadStagedFile({
              uploadId: input.stagedUploadId,
              fileToken: rawFile.stagedFileToken,
              scope: input.scope,
              agentId: input.agentId,
              skillId,
              actorId: input.actorId,
            });
            if (!staged) {
              return { status: "validation", message: `Berkas staged tidak ditemukan: ${file.path}` };
            }
            if (staged.checksum !== file.checksum) {
              return { status: "validation", message: `Checksum berkas staged tidak cocok: ${file.path}` };
            }
            storageKey = staged.storageKey;
          } else {
            const existingKey = checksumToKey.get(file.checksum);
            if (existingKey) {
              storageKey = existingKey;
            } else {
              storageKey = skillStorageKey(input.scope, { skillId, revisionId, fileChecksum: file.checksum });
              await repository.uploadObject({ key: storageKey, bytes, contentType: file.mimeType });
              uploadedKeys.push(storageKey);
              checksumToKey.set(file.checksum, storageKey);
            }
          }

          fileEntries.push({
            id: file.id,
            path: file.path,
            storageKey,
            mimeType: file.mimeType,
            byteSize: file.byteSize,
            checksum: file.checksum,
            isText: file.isText,
          });
        }

        await repository.replaceUploadFiles(input.stagedUploadId, fileEntries);

        const result = await repository.commitRevision({
          actorId: input.actorId,
          institutionId: input.scope.kind === "institution" ? input.scope.institutionId : "",
          agentId: input.agentId,
          skillId,
          packageId: input.packageId ?? skillId,
          revisionId,
          uploadId: input.stagedUploadId,
          expectedLockVersion: input.expectedLockVersion,
          source: input.source,
          rootChecksum: validated.package.rootChecksum,
          specFlavor: validated.package.specFlavor,
          validation: validated.package.validation,
          modelName: input.modelName,
          projection,
        });

        return { status: "success", ...result, rootChecksum: validated.package.rootChecksum };
      } catch (error) {
        if (isConflict(error)) {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }

        try {
          if (uploadedKeys.length > 0) {
            await repository.removeObjects(uploadedKeys);
          }
        } catch { /* cleanup failures are non-fatal */ }

        await repository.appendFailureAudit({
          scope: input.scope,
          actorId: input.actorId,
          action: "skill_package.commit",
          objectId: input.skillId ?? skillId,
          result: "failure",
          metadata: {
            error: sanitizeErrorCode(error),
          },
        });

        return {
          status: "unavailable",
          message: "Layanan tidak tersedia.",
        };
      }
    },

    async readFile(input: { scope: ResourceScope; agentId: string; skillId: string; fileId: string }) {
      const file = await repository.loadStoredFile(input);
      if (!file) throw new Error("File Skill tidak ditemukan.");
      const bytes = await repository.downloadObject(file.storageKey);
      if (sha256(bytes) !== file.checksum) throw new Error("Checksum file tersimpan tidak cocok.");
      return bytes;
    },

    async load(input: { scope: ResourceScope; agentId: string; skillId: string }): Promise<SkillEditorState & {
      publicationStatus: SkillPublicationStatus;
      archivedAt: string | null;
      systemRole: SkillSystemRole | null;
    }> {
      const studio = await repository.loadStudio(input);
      if (!studio) throw new Error("Skill tidak ditemukan.");

      const files = studio.files.map(({ storageKey: _storageKey, ...file }) => file);
      if (files.length === 0 && studio.packageId === null) {
        const text = createSkillMarkdownFromProjection(studio.projection);
        const bytes = new TextEncoder().encode(text);
        files.push({
          id: randomUUID(),
          path: "SKILL.md",
          mimeType: "text/markdown",
          byteSize: bytes.byteLength,
          checksum: sha256(bytes),
          isText: true,
          text,
          stagedFileToken: null,
        });
      }

      return {
        mode: studio.packageId ? "edit" : "create",
        source: studio.source,
        agentId: studio.agentId,
        skillId: studio.skillId,
        packageId: studio.packageId,
        packageRevisionId: studio.revisionId,
        stagedUploadId: null,
        expectedLockVersion: studio.lockVersion,
        activePath: "SKILL.md",
        files,
        validation: studio.validation,
        dirty: false,
        publicationStatus: studio.publicationStatus,
        archivedAt: studio.archivedAt,
        systemRole: studio.systemRole,
      };
    },

    async downloadArchive(input: { scope: ResourceScope; agentId: string; skillId: string }) {
      const studio = await repository.loadStudio(input);
      if (!studio) throw new Error("Skill tidak ditemukan.");

      const skillFile = studio.files.find((f) => f.path === "SKILL.md");
      let safeName = "skill";
      if (skillFile?.text) {
        try {
          const { parseSkillMarkdown } = await import("./skill-md");
          const doc = parseSkillMarkdown(skillFile.text);
          safeName = normalizeSkillName(doc.frontmatter.name);
        } catch { /* fallback to default */ }
      }

      const bytesByPath = new Map<string, Uint8Array>();
      for (const file of studio.files) {
        const bytes = await repository.downloadObject(file.storageKey!);
        if (sha256(bytes) !== file.checksum) throw new Error("Checksum file tersimpan tidak cocok.");
        bytesByPath.set(file.path, bytes);
      }

      const result = await exportSkillPackage(safeName, studio.files, async (f) => bytesByPath.get(f.path)!);
      return { bytes: result.bytes, safeName };
    },

    async duplicate(input: {
      actorId: string;
      scope: ResourceScope;
      agentId: string;
      sourceSkillId: string;
      expectedLockVersion: number;
      duplicateName: string;
    }) {
      const targetSkillId = randomUUID();
      const targetPackageId = randomUUID();
      const targetRevisionId = randomUUID();
      const targetUploadId = randomUUID();

      const skillFile = await repository.loadStudio({
        scope: input.scope,
        agentId: input.agentId,
        skillId: input.sourceSkillId,
      });
      if (!skillFile) throw new Error("Skill sumber tidak ditemukan.");

      return repository.duplicateSkill({
        actorId: input.actorId,
        institutionId: input.scope.kind === "institution" ? input.scope.institutionId : "",
        agentId: input.agentId,
        sourceSkillId: input.sourceSkillId,
        targetSkillId,
        targetPackageId,
        targetRevisionId,
        targetUploadId,
        expectedLockVersion: input.expectedLockVersion,
        duplicateName: input.duplicateName,
        rootChecksum: skillFile.files.length > 0
          ? rootChecksum(skillFile.files)
          : "",
      });
    },
  };

  return service;
}

export type CreateSkillParams = {
  agentId: string;
  name: string;
  description: string;
  instructions: string;
  files: Array<{ path: string; bytes: Uint8Array }>;
  source: SkillPackageSource;
  modelName: string | null;
};

export type SaveSkillParams = CreateSkillParams & {
  expectedLockVersion: number;
};

export type DuplicateSkillParams = {
  name: string;
};

export type LifecycleSuccess = {
  status: "success";
  skillId: string;
  activePackageRevisionId: string;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  lockVersion: number;
};

export type LifecycleResult =
  | LifecycleSuccess
  | { status: "conflict"; message: string }
  | { status: "unknown"; message: string };

export function createSkillLifecycleService(repository: SkillRepository) {
  async function commitWithUpload(
    ctx: SkillMutationContext,
    params: {
      skillId: string;
      name: string;
      description: string;
      instructions: string;
      files: Array<{ path: string; bytes: Uint8Array }>;
      source: SkillPackageSource;
      modelName: string | null;
      expectedLockVersion: number;
    },
  ): Promise<LifecycleResult> {
    const rawFiles = params.files.map((f) => ({ id: randomUUID(), path: f.path, bytes: f.bytes }));
    const validated = validatePackageFilesWithBytes(rawFiles);
    const skillFile = validated.package.files.find((f) => f.path === "SKILL.md")!;
    const projection = projectSkillMarkdown(skillFile.text!);

    const revisionId = randomUUID();
    const uploadId = randomUUID();
    const packageId = randomUUID();
    const uploadedKeys: string[] = [];
    const checksumToKey = new Map<string, string>();

    try {
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      await repository.createUpload({
        id: uploadId,
        scope: ctx.scope,
        agentId: ctx.agentId,
        skillId: params.skillId,
        revisionId,
        actorId: ctx.actorId,
        expiresAt,
      });

      const fileEntries: Array<{
        id: string; path: string; storageKey: string; mimeType: string;
        byteSize: number; checksum: string; isText: boolean;
      }> = [];

      for (const file of validated.package.files) {
        const fileId = file.id;
        const existingKey = checksumToKey.get(file.checksum);
        let storageKey: string;

        if (existingKey) {
          storageKey = existingKey;
        } else {
          storageKey = skillStorageKey(ctx.scope, { skillId: params.skillId, revisionId, fileChecksum: file.checksum });
          const bytes = validated.bytesByPath.get(file.path)!;
          await repository.uploadObject({ key: storageKey, bytes, contentType: file.mimeType });
          uploadedKeys.push(storageKey);
          checksumToKey.set(file.checksum, storageKey);
        }

        fileEntries.push({
          id: fileId,
          path: file.path,
          storageKey,
          mimeType: file.mimeType,
          byteSize: file.byteSize,
          checksum: file.checksum,
          isText: file.isText,
        });
      }

      await repository.replaceUploadFiles(uploadId, fileEntries);

      const receipt = await repository.commitSkillRevision(ctx, {
        skillId: params.skillId,
        packageId,
        revisionId,
        uploadId,
        expectedLockVersion: params.expectedLockVersion,
        source: params.source,
        rootChecksum: validated.package.rootChecksum,
        specFlavor: validated.package.specFlavor,
        validation: validated.package.validation,
        modelName: params.modelName,
        projection: {
          name: params.name,
          description: params.description,
          instructions: params.instructions,
        },
      });

      return { status: "success", ...receipt };
    } catch (error) {
      if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
        return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
      }

      try {
        if (uploadedKeys.length > 0) {
          await repository.removeObjects(uploadedKeys);
        }
      } catch { /* non-fatal */ }

      await repository.appendFailureAudit({
        scope: ctx.scope,
        actorId: ctx.actorId,
        action: "skill_package.lifecycle_commit",
        objectId: params.skillId,
        result: "failure",
        metadata: {
          error: sanitizeErrorCode(error),
        },
      });

      return { status: "unknown", message: "Layanan tidak tersedia." };
    }
  }

  const service = {
    async create(
      ctx: SkillMutationContext,
      params: CreateSkillParams,
    ): Promise<LifecycleResult> {
      const skillId = randomUUID();
      return commitWithUpload(
        ctx,
        { ...params, skillId, expectedLockVersion: 0 },
      );
    },

    async save(
      ctx: SkillMutationContext,
      skillId: string,
      params: SaveSkillParams,
    ): Promise<LifecycleResult> {
      return commitWithUpload(
        ctx,
        { ...params, skillId, expectedLockVersion: params.expectedLockVersion },
      );
    },

    async duplicate(
      ctx: SkillMutationContext,
      sourceSkillId: string,
      params: DuplicateSkillParams,
    ): Promise<LifecycleResult> {
      const studio = await repository.loadStudio({
        scope: ctx.scope,
        agentId: ctx.agentId,
        skillId: sourceSkillId,
      });
      if (!studio) {
        return { status: "unknown", message: "Skill sumber tidak ditemukan." };
      }

      const files: Array<{ path: string; bytes: Uint8Array }> = [];
      for (const f of studio.files) {
        if (f.path === "SKILL.md" && f.isText && f.text !== null) {
          const doc = parseSkillMarkdown(f.text);
          const rewritten = `---\nname: ${params.name}\ndescription: ${studio.projection.description}\n---\n${doc.body}`;
          files.push({ path: f.path, bytes: new TextEncoder().encode(rewritten) });
        } else if (f.isText && f.text !== null) {
          files.push({ path: f.path, bytes: new TextEncoder().encode(f.text) });
        } else if (f.storageKey) {
          const bytes = await repository.downloadObject(f.storageKey);
          files.push({ path: f.path, bytes });
        }
      }

      return service.create(ctx, {
        agentId: ctx.agentId,
        name: params.name,
        description: studio.projection.description,
        instructions: studio.projection.instructions,
        files,
        source: "duplicate",
        modelName: null,
      });
    },

    async publish(
      ctx: SkillMutationContext,
      skillId: string,
      lockVersion: number,
    ): Promise<LifecycleResult> {
      try {
        const receipt = await repository.setSkillPublication(ctx, {
          skillId,
          status: "published",
          expectedLockVersion: lockVersion,
        });
        return { status: "success", ...receipt };
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }
        return { status: "unknown", message: "Gagal mempublikasikan skill." };
      }
    },

    async unpublish(
      ctx: SkillMutationContext,
      skillId: string,
      lockVersion: number,
    ): Promise<LifecycleResult> {
      try {
        const receipt = await repository.setSkillPublication(ctx, {
          skillId,
          status: "unpublished",
          expectedLockVersion: lockVersion,
        });
        return { status: "success", ...receipt };
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }
        return { status: "unknown", message: "Gagal menurunkan publikasi skill." };
      }
    },

    async archive(
      ctx: SkillMutationContext,
      skillId: string,
      lockVersion: number,
    ): Promise<LifecycleResult> {
      try {
        const receipt = await repository.archiveSkill(ctx, {
          skillId,
          expectedLockVersion: lockVersion,
        });
        return { status: "success", ...receipt };
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }
        return { status: "unknown", message: "Gagal mengarsipkan skill." };
      }
    },

    async restore(
      ctx: SkillMutationContext,
      skillId: string,
      lockVersion: number,
    ): Promise<LifecycleResult> {
      try {
        const receipt = await repository.restoreSkill(ctx, {
          skillId,
          expectedLockVersion: lockVersion,
        });
        return { status: "success", ...receipt };
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }
        return { status: "unknown", message: "Gagal memulihkan skill." };
      }
    },

    async hardDelete(
      ctx: SkillMutationContext,
      skillId: string,
      lockVersion: number,
    ): Promise<LifecycleResult> {
      let receipt: { skillId: string; cleanupJobId: string; objectKeys: string[] };
      try {
        receipt = await repository.hardDeleteSkill(ctx, {
          skillId,
          expectedLockVersion: lockVersion,
        });
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "40001") {
          return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
        }
        return { status: "unknown", message: "Gagal menghapus skill." };
      }

      try {
        if (receipt.objectKeys.length > 0) {
          await repository.removeObjects(receipt.objectKeys);
        }
        await repository.completeCleanupJob(receipt.cleanupJobId);
      } catch (error) {
        return {
          status: "unknown",
          message: error instanceof Error ? error.message : "Gagal membersihkan penyimpanan.",
        };
      }

      return {
        status: "success",
        skillId: receipt.skillId,
        activePackageRevisionId: "",
        publicationStatus: "unpublished",
        archivedAt: null,
        lockVersion: 0,
      };
    },
  };

  return service;
}
