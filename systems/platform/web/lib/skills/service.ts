import { randomUUID } from "node:crypto";
import { sha256, rootChecksum } from "./checksum";
import type { GenerationModel } from "@/lib/ai/types";
import { createSkillMarkdownFromProjection, normalizeSkillName } from "./skill-md";
import { exportSkillPackage } from "./exporter";
import { projectSkillMarkdown } from "./skill-md";
import type { SkillRepository } from "./repository";
import type { SkillCommitResult, SkillEditorState, SkillPackageSource } from "./types";
import { validatePackageFilesWithBytes } from "./validator";

export async function commitEvaluationCandidate(
  repository: SkillRepository,
  ctx: {
    actorId: string;
    institutionId: string;
    agentId: string;
    skillId: string;
    packageId: string | null;
  },
  params: {
    archive: Buffer;
    lockVersion: number;
  },
): Promise<{ revisionId: string }> {
  const { parseSkillUploadWithBytes } = await import("./archive");
  const input = await parseSkillUploadWithBytes({ fileName: "candidate.skill", bytes: params.archive });
  const files = input.package.files.map((f) => ({
    path: f.path,
    bytes: input.bytesByPath.get(f.path)!,
  }));
  const service = createSkillRevisionService(repository);
  const result = await service.commit({
    actorId: ctx.actorId,
    institutionId: ctx.institutionId,
    agentId: ctx.agentId,
    skillId: ctx.skillId,
    packageId: ctx.packageId,
    stagedUploadId: null,
    expectedLockVersion: params.lockVersion,
    source: "ai",
    modelName: "gemma4:31b",
    files,
  });
  if (result.status !== "success") {
    throw new Error("PROMOTION_COMMIT_FAILED");
  }
  return { revisionId: result.revisionId };
}

type CommitInput = {
  actorId: string;
  institutionId: string;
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

type CommitPreparedInput = {
  actorId: string;
  institutionId: string;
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
      const institutionId = input.institutionId;
      const agentId = input.agentId;

      const rawFiles = input.files.map((f) => ({ id: randomUUID(), path: f.path, bytes: f.bytes }));
      const validated = validatePackageFilesWithBytes(rawFiles);

      const skillFile = validated.package.files.find((f) => f.path === "SKILL.md")!;
      const projection = projectSkillMarkdown(skillFile.text!);

      const skillId = input.skillId ?? randomUUID();
      const revisionId = randomUUID();
      const uploadId = input.stagedUploadId ?? randomUUID();

      const uploadedKeys: string[] = [];

      try {
        if (!input.stagedUploadId) {
          const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
          await repository.createUpload({
            id: uploadId,
            institutionId,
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
          const storageKey = `skill-packages/${institutionId}/${agentId}/${skillId}/${revisionId}/${fileId}`;
          const bytes = validated.bytesByPath.get(file.path)!;

          await repository.uploadObject({
            key: storageKey,
            bytes,
            contentType: file.mimeType,
          });
          uploadedKeys.push(storageKey);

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

        const result = await repository.commitRevision({
          actorId: input.actorId,
          institutionId,
          agentId,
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
        });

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
          institutionId,
          actorId: input.actorId,
          action: "skill_package.commit",
          objectId: input.skillId ?? skillId,
          result: "failure",
          metadata: {
            error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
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
              institutionId: input.institutionId,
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
            storageKey = `skill-packages/${input.institutionId}/${input.agentId}/${skillId}/${revisionId}/${file.id}`;
            await repository.uploadObject({ key: storageKey, bytes, contentType: file.mimeType });
            uploadedKeys.push(storageKey);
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
          institutionId: input.institutionId,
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
          institutionId: input.institutionId,
          actorId: input.actorId,
          action: "skill_package.commit",
          objectId: input.skillId ?? skillId,
          result: "failure",
          metadata: {
            error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
          },
        });

        return {
          status: "unavailable",
          message: "Layanan tidak tersedia.",
        };
      }
    },

    async readFile(input: { institutionId: string; agentId: string; skillId: string; fileId: string }) {
      const file = await repository.loadStoredFile(input);
      if (!file) throw new Error("File Skill tidak ditemukan.");
      const bytes = await repository.downloadObject(file.storageKey);
      if (sha256(bytes) !== file.checksum) throw new Error("Checksum file tersimpan tidak cocok.");
      return bytes;
    },

    async load(input: { institutionId: string; agentId: string; skillId: string }): Promise<SkillEditorState> {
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
      };
    },

    async downloadArchive(input: { institutionId: string; agentId: string; skillId: string }) {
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

      const bytes = await exportSkillPackage(studio.files, async (f) => bytesByPath.get(f.path)!);
      return { bytes, safeName };
    },

    async duplicate(input: {
      actorId: string;
      institutionId: string;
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
        institutionId: input.institutionId,
        agentId: input.agentId,
        skillId: input.sourceSkillId,
      });
      if (!skillFile) throw new Error("Skill sumber tidak ditemukan.");

      return repository.duplicateSkill({
        actorId: input.actorId,
        institutionId: input.institutionId,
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
