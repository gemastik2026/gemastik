import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { skillDescriptionSchema, skillInstructionsSchema, skillNameSchema } from "./schema";
import type { SkillMarkdownDocument, SkillProjection } from "./types";
import { recordOf } from "../common/value";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

const compatibilityNameSchema = z
  .string()
  .trim()
  .min(1, "Nama Skill wajib diisi.")
  .max(120, "Nama Skill maksimal 120 karakter untuk paket kompatibilitas.")
  .regex(/^[^\u0000\r\n]+$/, "Nama Skill mengandung karakter yang tidak aman.");

type SkillCompatibilityDiagnostic = {
  code: string;
  message: string;
  path: string | null;
};

export type CompatibleSkillMarkdownResult = {
  document: SkillMarkdownDocument;
  warnings: SkillCompatibilityDiagnostic[];
};

export function normalizeSkillName(value: string) {
  const normalized = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  let start = 0;
  while (start < normalized.length && normalized[start] === "-") start += 1;
  let end = normalized.length;
  while (end > start && normalized[end - 1] === "-") end -= 1;
  let truncated = normalized.slice(start, end).slice(0, 64);
  while (truncated.endsWith("-")) truncated = truncated.slice(0, -1);
  return truncated || "skill";
}

export function parseSkillMarkdown(markdown: string): SkillMarkdownDocument {
  const match = FRONTMATTER.exec(markdown.replace(/^\uFEFF/, ""));
  if (!match) throw new Error("SKILL.md wajib memiliki YAML frontmatter.");
  const document = parseDocument(requiredValue_(match[1]), {
    uniqueKeys: true,
  });
  if (document.errors.length) throw new Error("Frontmatter SKILL.md tidak valid.");
  const value: unknown = document.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Frontmatter SKILL.md harus berupa object.");
  }
  const frontmatter = recordOf(value);
  const name = skillNameSchema.parse(frontmatter["name"]);
  const description = skillDescriptionSchema.parse(frontmatter["description"]);
  const body = requiredValue(match[2]).replace(/\s+$/, "");
  skillInstructionsSchema.parse(body);
  return {
    frontmatter: { ...frontmatter, name, description },
    body,
  };
}

function recoverSafeScalarFrontmatter(source: string) {
  let recovered = false;
  const lines = source.split(/\r?\n/).map((line) => {
    const match = /^( *)([A-Za-z][A-Za-z0-9_-]*):(\s+)(.+)$/.exec(line);
    if (!match) return line;
    const value = match[4];

    if (
      !requiredValue(value).includes(":") ||
      /^["']/.test(requiredValue_(value)) ||
      /^[\[\]{}|>-]/.test(requiredValue_(value)) ||
      /\s+#/.test(requiredValue_(value))
    )
      return line;
    recovered = true;
    return `${match[1] ?? ""}${match[2] ?? ""}: ${JSON.stringify(requiredValue_(value))}`;
  });
  return { source: lines.join("\n"), recovered };
}

function compatibilityWarning(code: string, message: string, path: string | null = "SKILL.md") {
  return { code, message, path } satisfies SkillCompatibilityDiagnostic;
}

export function parseCompatibleSkillMarkdown(
  markdown: string,
  parentDirectory?: string,
): CompatibleSkillMarkdownResult {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const match = FRONTMATTER.exec(normalized);
  if (!match) throw new Error("SKILL.md wajib memiliki YAML frontmatter.");

  let frontmatterSource = match[1];
  let document = parseDocument(requiredValue_(frontmatterSource), {
    uniqueKeys: true,
  });
  const warnings: SkillCompatibilityDiagnostic[] = [];
  if (document.errors.length > 0) {
    const recovered = recoverSafeScalarFrontmatter(requiredValue_(frontmatterSource));
    if (!recovered.recovered) throw new Error("Frontmatter SKILL.md tidak valid.");
    frontmatterSource = recovered.source;
    document = parseDocument(frontmatterSource, { uniqueKeys: true });
    if (document.errors.length > 0) throw new Error("Frontmatter SKILL.md tidak valid.");
    warnings.push(
      compatibilityWarning(
        "FRONTMATTER_RECOVERED",
        "Frontmatter dipulihkan dari scalar YAML yang tidak dikutip.",
      ),
    );
  }

  const value: unknown = document.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Frontmatter SKILL.md harus berupa object.");
  }
  const frontmatter = recordOf(value);
  const rawName = compatibilityNameSchema.parse(frontmatter["name"]);
  const description = skillDescriptionSchema.parse(frontmatter["description"]);
  const body = requiredValue(match[2]).replace(/\s+$/, "");
  skillInstructionsSchema.parse(body);

  for (const key of ["license", "compatibility", "allowed-tools"] as const) {
    if (frontmatter[key] !== undefined && typeof frontmatter[key] !== "string") {
      warnings.push(
        compatibilityWarning(
          "OPTIONAL_FRONTMATTER_SHAPE",
          `Frontmatter '${key}' bukan scalar string; nilainya dipertahankan sebagai metadata.`,
        ),
      );
    }
  }
  if (
    frontmatter["metadata"] !== undefined &&
    (!frontmatter["metadata"] ||
      typeof frontmatter["metadata"] !== "object" ||
      Array.isArray(frontmatter["metadata"]))
  ) {
    warnings.push(
      compatibilityWarning(
        "OPTIONAL_FRONTMATTER_SHAPE",
        "Frontmatter 'metadata' bukan object; nilainya dipertahankan sebagai metadata.",
      ),
    );
  }

  if (!skillNameSchema.safeParse(rawName).success) {
    warnings.push(
      compatibilityWarning(
        "NAME_NON_CANONICAL",
        "Nama Skill dipertahankan untuk kompatibilitas, tetapi belum memenuhi format canonical.",
      ),
    );
  }
  if (parentDirectory) {
    const directory = parentDirectory.replace(/\\/g, "/").split("/").filter(Boolean).at(-1);
    if (directory && directory !== rawName) {
      warnings.push(
        compatibilityWarning(
          "NAME_DIRECTORY_MISMATCH",
          "Nama Skill tidak sama dengan nama direktori paket dan dipertahankan apa adanya.",
        ),
      );
    }
  }
  if (body.length > 20_000 || body.split(/\r?\n/).length > 500) {
    warnings.push(
      compatibilityWarning(
        "SKILL_BODY_RECOMMENDED_LIMIT",
        "Instruksi Skill melampaui ukuran rekomendasi 20.000 karakter atau 500 baris.",
      ),
    );
  }

  return {
    document: {
      frontmatter: { ...frontmatter, name: rawName, description },
      body,
    },
    warnings,
  };
}

function serializeSkillMarkdown(document: SkillMarkdownDocument) {
  const { name, description, ...unknown } = document.frontmatter;
  const ordered = {
    name: skillNameSchema.parse(name),
    description: skillDescriptionSchema.parse(description),
    ...Object.fromEntries(Object.entries(unknown).sort(([a], [b]) => a.localeCompare(b))),
  };
  const yamlOptions = { lineWidth: 0 };
  return `---\n${stringify(ordered, yamlOptions).trimEnd()}\n---\n${document.body.replace(/^\n+/, "").replace(/\s+$/, "")}\n`;
}

export function projectSkillMarkdown(markdown: string): SkillProjection {
  const parsed = parseSkillMarkdown(markdown);
  return {
    name: parsed.frontmatter.name,
    description: parsed.frontmatter.description,
    instructions: parsed.body.trim(),
  };
}

export function projectCompatibleSkillMarkdown(markdown: string): SkillProjection {
  const parsed = parseCompatibleSkillMarkdown(markdown);
  return {
    name: parsed.document.frontmatter.name,
    description: parsed.document.frontmatter.description,
    instructions: parsed.document.body.trim(),
  };
}

export function createSkillMarkdownFromProjection(projection: SkillProjection) {
  return serializeSkillMarkdown({
    frontmatter: {
      name: normalizeSkillName(projection.name),
      description: projection.description.trim() || "Jelaskan kapan Skill ini harus digunakan.",
    },
    body: projection.instructions,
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
  return stringify(
    {
      interface: {
        display_name: displayName || "Skill",
        short_description:
          shortDescription.length >= 25
            ? shortDescription
            : "Buat dan perbarui Skill secara terarah.",
        default_prompt: `Gunakan $${name} untuk menyelesaikan tugas ini.`,
      },
    },
    { lineWidth: 0 },
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
