import { randomUUID } from "node:crypto";
import { creatorFileOperationSchema, type CreatorFileOperation } from "./contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { normalizeSafePath } from "@/lib/skills/proposal";
import { skillWorkingFileSchema } from "@/lib/skills/schema";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";

export type { CreatorFileOperation } from "./contracts";

export type CreatorFileOperationResult = {
  files: SkillWorkingFile[];
  operations: CreatorFileOperation[];
  validation: SkillValidationResult;
  rootChecksum: string;
};

export type CreatorFileOperationErrorCode =
  | "CREATOR_FILE_OPERATION_INVALID"
  | "CREATOR_FILE_CHECKSUM_STALE"
  | "CREATOR_BINARY_EDIT_DENIED"
  | "CREATOR_SKILL_ENTRYPOINT_REQUIRED"
  | "CREATOR_WORKING_TREE_INVALID";

export class CreatorFileOperationError extends Error {
  constructor(
    readonly code: CreatorFileOperationErrorCode,
    message = "Creator file operation rejected",
  ) {
    super(message);
    this.name = "CreatorFileOperationError";
  }
}

function normalizeOperationPaths(operation: CreatorFileOperation): CreatorFileOperation {
  if (operation.kind === "rename") {
    return { ...operation, from: normalizeSafePath(operation.from), to: normalizeSafePath(operation.to) };
  }
  return { ...operation, path: normalizeSafePath(operation.path) };
}

function assertDistinctOperationPaths(operations: CreatorFileOperation[]) {
  const seen = new Set<string>();
  for (const operation of operations) {
    const paths = operation.kind === "rename" ? [operation.from, operation.to] : [operation.path];
    for (const path of paths) {
      const key = path.toLocaleLowerCase("en-US");
      if (seen.has(key)) {
        throw new CreatorFileOperationError("CREATOR_FILE_OPERATION_INVALID", "Operasi memuat path terduplikasi.");
      }
      seen.add(key);
    }
  }
}

function findPath(files: SkillWorkingFile[], path: string) {
  const key = path.toLocaleLowerCase("en-US");
  return files.find((file) => file.path.toLocaleLowerCase("en-US") === key);
}

function requireSource(current: SkillWorkingFile | undefined, path: string): asserts current is SkillWorkingFile {
  if (!current) throw new CreatorFileOperationError("CREATOR_FILE_OPERATION_INVALID", `File ${path} tidak ditemukan.`);
}

function requireTextTarget(file: SkillWorkingFile, path: string): void {
  if (!file.isText) {
    throw new CreatorFileOperationError("CREATOR_BINARY_EDIT_DENIED", `File ${path} bukan file teks.`);
  }
}

function requireFreshChecksum(file: SkillWorkingFile, expected: string): void {
  if (file.checksum !== expected) {
    throw new CreatorFileOperationError("CREATOR_FILE_CHECKSUM_STALE", "Checksum file sudah berubah sejak operasi dibuat.");
  }
}

function replaceFile(files: SkillWorkingFile[], current: SkillWorkingFile, next: SkillWorkingFile): void {
  files[files.indexOf(current)] = next;
}

function applyOperation(files: SkillWorkingFile[], operation: CreatorFileOperation): void {
  if (operation.kind === "create") {
    if (findPath(files, operation.path)) {
      throw new CreatorFileOperationError("CREATOR_FILE_OPERATION_INVALID", `File ${operation.path} sudah ada.`);
    }
    const bytes = new TextEncoder().encode(operation.text);
    files.push({
      id: randomUUID(),
      path: operation.path,
      mimeType: operation.mimeType,
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text: operation.text,
      stagedFileToken: null,
      origin: { kind: "inline" },
    });
    return;
  }

  if (operation.kind === "rename") {
    const source = files.find((file) => file.path === operation.from);
    requireSource(source, operation.from);
    if (operation.from === SKILL_ENTRYPOINT) {
      throw new CreatorFileOperationError("CREATOR_SKILL_ENTRYPOINT_REQUIRED", "SKILL.md tidak dapat diubah namanya.");
    }
    requireTextTarget(source, operation.from);
    requireFreshChecksum(source, operation.beforeChecksum);
    if (findPath(files, operation.to)) {
      throw new CreatorFileOperationError("CREATOR_FILE_OPERATION_INVALID", `File ${operation.to} sudah ada.`);
    }
    replaceFile(files, source, { ...source, path: operation.to });
    return;
  }

  const current = files.find((file) => file.path === operation.path);
  requireSource(current, operation.path);
  requireTextTarget(current, operation.path);
  requireFreshChecksum(current, operation.beforeChecksum);

  if (operation.kind === "update") {
    const bytes = new TextEncoder().encode(operation.text);
    replaceFile(files, current, {
      ...current,
      text: operation.text,
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      origin: { kind: "inline" },
    });
    return;
  }

  if (operation.path === SKILL_ENTRYPOINT) {
    throw new CreatorFileOperationError("CREATOR_SKILL_ENTRYPOINT_REQUIRED", "SKILL.md tidak dapat dihapus.");
  }
  files.splice(files.indexOf(current), 1);
}

export async function applyCreatorFileOperations(input: {
  files: SkillWorkingFile[];
  operations: CreatorFileOperation[];
}): Promise<CreatorFileOperationResult> {
  let files: SkillWorkingFile[];
  try {
    files = skillWorkingFileSchema.array().parse(input.files);
  } catch {
    throw new CreatorFileOperationError("CREATOR_WORKING_TREE_INVALID");
  }

  let operations: CreatorFileOperation[];
  try {
    operations = creatorFileOperationSchema.array().parse(input.operations);
  } catch {
    throw new CreatorFileOperationError("CREATOR_FILE_OPERATION_INVALID");
  }
  operations = operations.map(normalizeOperationPaths);

  assertDistinctOperationPaths(operations);

  const working = files.map((file) => ({ ...file, path: normalizeSafePath(file.path) }));

  for (const operation of operations) {
    applyOperation(working, operation);
  }

  const validation = validateSkillWorkingFiles(working);
  if (validation.status === "invalid") {
    throw new CreatorFileOperationError("CREATOR_WORKING_TREE_INVALID");
  }

  return {
    files: working,
    operations,
    validation,
    rootChecksum: rootChecksum(working),
  };
}
