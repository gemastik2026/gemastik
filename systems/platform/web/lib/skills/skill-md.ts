import { parseDocument, stringify } from "yaml";
import { skillDescriptionSchema, skillInstructionsSchema, skillNameSchema } from "./schema";
import type { SkillMarkdownDocument, SkillProjection } from "./types";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

export function normalizeSkillName(value: string) {
  const normalized = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return normalized || "skill";
}

export function parseSkillMarkdown(markdown: string): SkillMarkdownDocument {
  const match = FRONTMATTER.exec(markdown.replace(/^\uFEFF/, ""));
  if (!match) throw new Error("SKILL.md wajib memiliki YAML frontmatter.");
  const document = parseDocument(match[1], { uniqueKeys: true });
  if (document.errors.length) throw new Error("Frontmatter SKILL.md tidak valid.");
  const value = document.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Frontmatter SKILL.md harus berupa object.");
  }
  const frontmatter = value as Record<string, unknown>;
  const name = skillNameSchema.parse(frontmatter.name);
  const description = skillDescriptionSchema.parse(frontmatter.description);
  const body = match[2].replace(/\s+$/, "");
  skillInstructionsSchema.parse(body);
  return {
    frontmatter: { ...frontmatter, name, description },
    body,
  };
}

export function serializeSkillMarkdown(document: SkillMarkdownDocument) {
  const { name, description, ...unknown } = document.frontmatter;
  const ordered = {
    name: skillNameSchema.parse(name),
    description: skillDescriptionSchema.parse(description),
    ...Object.fromEntries(Object.entries(unknown).sort(([a], [b]) => a.localeCompare(b))),
  };
  return `---\n${stringify(ordered, { lineWidth: 0 }).trimEnd()}\n---\n${document.body.replace(/^\n+/, "").replace(/\s+$/, "")}\n`;
}

export function projectSkillMarkdown(markdown: string): SkillProjection {
  const parsed = parseSkillMarkdown(markdown);
  return {
    name: parsed.frontmatter.name,
    description: parsed.frontmatter.description,
    instructions: parsed.body.trim(),
  };
}

export function createSkillMarkdownFromProjection(projection: SkillProjection) {
  return serializeSkillMarkdown({
    frontmatter: {
      name: normalizeSkillName(projection.name),
      description: projection.description.trim()
        || "Jelaskan kapan Skill ini harus digunakan.",
    },
    body: projection.instructions,
  });
}

export function createManualSkillMarkdown(initialName: string) {
  return serializeSkillMarkdown({
    frontmatter: {
      name: normalizeSkillName(initialName),
      description: "Jelaskan kapan Skill ini harus digunakan.",
    },
    body: "",
  });
}

export function createManualOpenAiYaml(initialName: string) {
  const name = normalizeSkillName(initialName);
  const displayName = name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
    .slice(0, 64);
  const shortDescription = `Gunakan Skill ${name} untuk bantuan terarah.`.slice(0, 64);
  return stringify({
    interface: {
      display_name: displayName || "Skill",
      short_description: shortDescription.length >= 25 ? shortDescription : "Buat dan perbarui Skill secara terarah.",
      default_prompt: `Gunakan $${name} untuk menyelesaikan tugas ini.`,
    },
  }, { lineWidth: 0 });
}
