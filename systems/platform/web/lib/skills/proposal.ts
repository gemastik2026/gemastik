import { randomUUID } from "node:crypto";
import { sha256 } from "./checksum";
import { normalizedSkillPathSchema } from "./schema";
import { parseSkillMarkdown } from "./skill-md";
import type { SkillPackageFile } from "./types";

export type SkillProposal = {
  operations: Array<
    | { op: "create" | "update"; path: string; text: string }
    | { op: "delete"; path: string }
  >;
};

export function applySkillProposal(
  files: SkillPackageFile[],
  proposal: SkillProposal,
  selected = new Set(proposal.operations.map((operation) => operation.path)),
) {
  const next = new Map(files.map((file) => [file.path, { ...file }]));
  for (const operation of proposal.operations) {
    if (!selected.has(operation.path)) continue;
    const path = normalizedSkillPathSchema.parse(operation.path.normalize("NFC"));
    if (operation.op === "delete") {
      if (path === "SKILL.md") throw new Error("SKILL.md tidak dapat dihapus.");
      next.delete(path);
      continue;
    }
    const current = next.get(path);
    if (operation.op === "create" && current) throw new Error(`File ${path} sudah ada.`);
    if (operation.op === "update" && (!current || !current.isText)) {
      throw new Error(`File ${path} tidak dapat diperbarui sebagai text.`);
    }
    const bytes = Buffer.from(operation.text, "utf8");
    next.set(path, {
      id: current?.id ?? randomUUID(),
      path,
      mimeType: current?.mimeType ?? "text/plain",
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text: operation.text,
      stagedFileToken: null,
    });
  }
  return [...next.values()].sort((a, b) => Buffer.from(a.path).compare(Buffer.from(b.path)));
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
