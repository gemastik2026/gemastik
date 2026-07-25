import { randomUUID } from "node:crypto";
import { sha256 } from "./checksum";
import { normalizedSkillPathSchema } from "./schema";
import { parseSkillMarkdown } from "./skill-md";
import type { SkillPackageFile, SkillWorkingFile, SkillProposalOperation, SkillProposal } from "./types";

export type { SkillProposal, SkillProposalOperation };

export function applySkillProposalOperation(
  files: SkillWorkingFile[],
  operation: SkillProposalOperation,
): SkillWorkingFile[] {
  const path = normalizedSkillPathSchema.parse(operation.path.normalize("NFC"));

  if (operation.kind === "delete") {
    if (path === "SKILL.md") throw new Error("SKILL.md tidak dapat dihapus.");
    return files.filter((f) => f.path !== path);
  }

  const current = files.find((f) => f.path === path);

  if (operation.kind === "create") {
    if (current) throw new Error(`File ${path} sudah ada.`);
    const bytes = Buffer.from(operation.after ?? "", "utf8");
    const newFile: SkillWorkingFile = {
      id: randomUUID(),
      path,
      mimeType: "text/plain",
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text: operation.after ?? "",
      stagedFileToken: null,
      origin: { kind: "inline" },
    };
    return [...files, newFile];
  }

  if (operation.kind === "update") {
    if (!current || !current.isText) {
      throw new Error(`File ${path} tidak dapat diperbarui.`);
    }
    if (current.text !== operation.before) {
      throw new Error(
        `Perubahan basi: file ${path} telah diubah sejak proposal dibuat. ` +
        `Silakan minta AI membuat ulang proposal.`,
      );
    }
    const bytes = Buffer.from(operation.after ?? "", "utf8");
    return files.map((f) =>
      f.path === path
        ? {
            ...f,
            text: operation.after ?? "",
            byteSize: bytes.byteLength,
            checksum: sha256(bytes),
          }
        : f,
    );
  }

  return files;
}

const TEXT_EXTENSIONS = new Set([
  ".md", ".txt", ".json", ".yaml", ".yml", ".ts", ".js", ".tsx", ".jsx",
  ".py", ".html", ".css", ".csv", ".xml", ".svg", ".toml", ".cfg", ".conf",
]);

function isTextPath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return true;
  return TEXT_EXTENSIONS.has(path.slice(dot).toLowerCase());
}

export function validateProposalOperation(
  operation: SkillProposalOperation,
  files: SkillPackageFile[],
): boolean {
  if (operation.kind === "delete" && operation.path === "SKILL.md") return false;
  if (operation.kind === "create") {
    if (!isTextPath(operation.path)) return false;
    const existing = files.find((f) => f.path === operation.path);
    if (existing && !existing.isText) return false;
    return true;
  }
  if (operation.kind === "update") {
    const file = files.find((f) => f.path === operation.path);
    if (!file || !file.isText) return false;
    return true;
  }
  if (operation.kind === "delete") {
    return operation.path !== "SKILL.md";
  }
  return true;
}

export function applySkillProposal(
  files: SkillWorkingFile[],
  proposal: SkillProposal,
  selected = new Set(proposal.operations.map((o) => o.id)),
): SkillWorkingFile[] {
  let result = [...files];
  for (const op of proposal.operations) {
    if (!selected.has(op.id)) continue;
    if (!validateProposalOperation(op, result)) continue;
    result = applySkillProposalOperation(result, op);
  }
  return result;
}

type RawAiOperation = { op?: string; kind?: string; path: string; text?: string; before?: string | null; after?: string | null };

export function normalizeAiProposal(
  raw: { operations: RawAiOperation[] },
  currentFiles: SkillPackageFile[],
): SkillProposal {
  const operations: SkillProposalOperation[] = raw.operations.map((op) => {
    if (op.kind) {
      return {
        id: randomUUID(),
        kind: op.kind as "create" | "update" | "delete",
        path: op.path,
        before: op.before ?? null,
        after: op.after ?? null,
      };
    }
    const current = currentFiles.find((f) => f.path === op.path);
    const kind = op.op === "create" ? "create" : op.op === "delete" ? "delete" : "update";
    const before = kind === "update" || kind === "delete" ? (current?.text ?? null) : null;
    const after = kind === "create" || kind === "update" ? (op.text ?? null) : null;
    return {
      id: randomUUID(),
      kind: kind as "create" | "update" | "delete",
      path: op.path,
      before,
      after,
    };
  });
  return { operations };
}

export function assertDescriptionOnlyChange(before: SkillPackageFile[], after: SkillPackageFile[]) {
  if (before.length !== after.length || before.some((file, index) => file.path !== after[index]?.path)) {
    throw new Error("Perbaiki deskripsi tidak boleh mengubah daftar file.");
  }
  for (const file of before) {
    const changed = after.find((candidate) => candidate.path === file.path);
    if (!changed) throw new Error("Perbaiki deskripsi tidak boleh menghapus file.");
    if (file.path !== "SKILL.md" && file.text !== changed.text) {
      throw new Error("Perbaiki deskripsi tidak boleh mengubah file lain.");
    }
  }
  const oldSkill = parseSkillMarkdown(before.find((file) => file.path === "SKILL.md")!.text!);
  const newSkill = parseSkillMarkdown(after.find((file) => file.path === "SKILL.md")!.text!);
  const { description: oldDescription, ...oldFrontmatter } = oldSkill.frontmatter;
  const { description: newDescription, ...newFrontmatter } = newSkill.frontmatter;
  void oldDescription;
  void newDescription;
  if (JSON.stringify(oldFrontmatter) !== JSON.stringify(newFrontmatter) || oldSkill.body !== newSkill.body) {
    throw new Error("Perbaiki deskripsi hanya boleh mengubah description.");
  }
}
