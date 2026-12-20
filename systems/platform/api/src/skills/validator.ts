import { TextDecoder } from "node:util";
import { parseDocument } from "yaml";
import { parseCompatibleSkillMarkdown } from "./skill-md";
import { rootChecksum, sha256 } from "./checksum";
import { SkillPackageError } from "./errors";
import { SKILL_PACKAGE_LIMITS } from "./schema";
import type {
  SkillMarkdownDocument,
  SkillPackage,
  SkillPackageFile,
  SkillValidationIssue,
} from "./types";
import { recordOf } from "../common/value";

export type RawSkillFile = { id: string; path: string; bytes: Uint8Array };

const KNOWN_FRONTMATTER = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const MIME = new Map([
  [".md", "text/markdown"],
  [".txt", "text/plain"],
  [".json", "application/json"],
  [".yaml", "application/yaml"],
  [".yml", "application/yaml"],
  [".ts", "text/typescript"],
  [".js", "text/javascript"],
  [".py", "text/x-python"],
  [".html", "text/html"],
  [".svg", "image/svg+xml"],
]);

function checkPathsAndCount<T extends { path: string }>(
  items: T[],
  byteSizeOf: (item: T) => number,
): T[] {
  if (items.length > SKILL_PACKAGE_LIMITS.files)
    throw new SkillPackageError("FILE_COUNT", "Paket melebihi 500 file.");
  const seen = new Set<string>();
  let expandedBytes = 0;
  return items.map((file) => {
    const path = file.path.replaceAll("\\", "/");
    if (path.includes("\0")) throw new SkillPackageError("NUL_PATH", "Path mengandung NUL.", path);
    if (path.startsWith("/"))
      throw new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", path);
    if (/^[a-zA-Z]:\//.test(path))
      throw new SkillPackageError("DRIVE_PREFIX", "Drive prefix ditolak.", path);
    const segments = path.split("/");
    if (segments.includes(".."))
      throw new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", path);
    if (segments.includes(""))
      throw new SkillPackageError("EMPTY_SEGMENT", "Segmen path kosong ditolak.", path);
    if (segments.length > SKILL_PACKAGE_LIMITS.pathSegments)
      throw new SkillPackageError("PATH_DEPTH", "Kedalaman path melebihi 20 segmen.", path);
    const normalizedPath = path.normalize("NFC");
    if (byteSizeOf(file) > SKILL_PACKAGE_LIMITS.maxFileBytes) {
      throw new SkillPackageError("FILE_SIZE", "Satu file melebihi 25 MB.", normalizedPath);
    }
    const collisionKey = normalizedPath.toLocaleLowerCase("en-US");
    if (seen.has(collisionKey)) {
      throw new SkillPackageError(
        "DUPLICATE_PATH",
        "Path terduplikasi setelah normalisasi.",
        normalizedPath,
      );
    }
    seen.add(collisionKey);
    expandedBytes += byteSizeOf(file);
    if (expandedBytes > SKILL_PACKAGE_LIMITS.expandedBytes) {
      throw new SkillPackageError("EXPANDED_SIZE", "Paket melebihi 100 MB.");
    }
    const canonicalPath =
      collisionKey === "skill.md"
        ? "SKILL.md"
        : collisionKey === "agents/openai.yaml"
          ? "agents/openai.yaml"
          : normalizedPath;
    return { ...file, path: canonicalPath };
  });
}

function validateRawFileSet(rawFiles: RawSkillFile[]) {
  return checkPathsAndCount(rawFiles, (file) => file.bytes.byteLength);
}

function normalizeOneWrapper(files: RawSkillFile[]) {
  const roots = new Set(files.map((file) => file.path.split("/")[0]));
  const rootSkill = files.some((file) => file.path.toLocaleLowerCase("en-US") === "skill.md");
  if (rootSkill || roots.size !== 1 || files.some((file) => !file.path.includes("/"))) return files;
  const wrapper = [...roots][0];
  if (!wrapper) throw new Error("Missing wrapper");
  return files.map((file) => ({
    ...file,
    path: file.path.slice(wrapper.length + 1),
  }));
}

function validateOpenAiMetadata(text: string, skillName: string): void {
  let value: unknown;
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    if (document.errors.length > 0) throw new Error("yaml");
    value = document.toJS();
  } catch {
    throw new SkillPackageError(
      "OPENAI_YAML_INVALID",
      "agents/openai.yaml tidak valid.",
      "agents/openai.yaml",
    );
  }
  const interfaceValue =
    value && typeof value === "object" && !Array.isArray(value)
      ? recordOf(value)["interface"]
      : null;
  if (!interfaceValue || typeof interfaceValue !== "object" || Array.isArray(interfaceValue)) {
    throw new SkillPackageError(
      "OPENAI_YAML_INVALID",
      "agents/openai.yaml wajib memiliki interface.",
      "agents/openai.yaml",
    );
  }
  const metadata = recordOf(interfaceValue);
  const displayName = metadata["display_name"];
  const shortDescription = metadata["short_description"];
  const defaultPrompt = metadata["default_prompt"];
  if (
    typeof displayName !== "string" ||
    displayName.trim().length === 0 ||
    displayName.length > 64 ||
    typeof shortDescription !== "string" ||
    shortDescription.length < 25 ||
    shortDescription.length > 64 ||
    typeof defaultPrompt !== "string" ||
    defaultPrompt.length === 0 ||
    !defaultPrompt.includes(`$${skillName}`)
  ) {
    throw new SkillPackageError(
      "OPENAI_YAML_INVALID",
      "agents/openai.yaml harus memuat display_name, short_description, dan default_prompt yang sesuai nama Skill.",
      "agents/openai.yaml",
    );
  }
}

function decodeText(bytes: Uint8Array) {
  if (bytes.subarray(0, 8_192).includes(0)) return null;
  try {
    return TEXT_DECODER.decode(bytes);
  } catch {
    return null;
  }
}

function mimeFor(path: string, isText: boolean) {
  const dot = path.lastIndexOf(".");
  const extension = dot < 0 ? "" : path.slice(dot).toLowerCase();
  return MIME.get(extension) ?? (isText ? "text/plain" : "application/octet-stream");
}

export function validatePackageFilesWithBytes(rawFiles: RawSkillFile[]) {
  const files = validateRawFileSet(normalizeOneWrapper(rawFiles));
  const entrypoints = files.filter((file) => file.path === "SKILL.md");
  if (entrypoints.length !== 1) {
    throw new SkillPackageError("SKILL_MD_COUNT", "Paket wajib memiliki tepat satu SKILL.md.");
  }
  const warnings: SkillValidationIssue[] = [];
  const converted: SkillPackageFile[] = files
    .map((file) => {
      const text = decodeText(file.bytes);
      const isText = text !== null;
      return {
        id: file.id,
        path: file.path.normalize("NFC"),
        mimeType: mimeFor(file.path, isText),
        byteSize: file.bytes.byteLength,
        checksum: sha256(file.bytes),
        isText,
        text,
        stagedFileToken: null,
      };
    })
    .sort((a, b) => Buffer.from(a.path).compare(Buffer.from(b.path)));
  const skillFile = converted.find((file) => file.path === "SKILL.md");
  if (!skillFile?.isText || skillFile.text === null) {
    throw new SkillPackageError("SKILL_MD_BINARY", "SKILL.md wajib berupa UTF-8 text.", "SKILL.md");
  }
  let document: SkillMarkdownDocument;
  try {
    const compatible = parseCompatibleSkillMarkdown(skillFile.text);
    document = compatible.document;
    warnings.push(...compatible.warnings);
  } catch {
    throw new SkillPackageError(
      "SKILL_MD_FRONTMATTER",
      "SKILL.md tidak memiliki frontmatter YAML yang valid.",
      "SKILL.md",
    );
  }
  const openaiMetadata = converted.find((file) => file.path === "agents/openai.yaml");
  if (openaiMetadata) {
    if (!openaiMetadata.isText || openaiMetadata.text === null) {
      throw new SkillPackageError(
        "OPENAI_YAML_INVALID",
        "agents/openai.yaml wajib berupa UTF-8 text.",
        "agents/openai.yaml",
      );
    }
    validateOpenAiMetadata(openaiMetadata.text, document.frontmatter.name);
  }
  for (const key of Object.keys(document.frontmatter)) {
    if (!KNOWN_FRONTMATTER.has(key)) {
      warnings.push({
        code: "UNKNOWN_FRONTMATTER",
        message: `Frontmatter '${key}' dipertahankan sebagai metadata kompatibilitas.`,
        path: "SKILL.md",
      });
    }
  }
  for (const file of converted) {
    if (/^(?:README|CHANGELOG|INSTALLATION_GUIDE)\.md$/i.test(file.path)) {
      warnings.push({
        code: "UNNECESSARY_DOCUMENTATION",
        message: `${file.path} tidak diperlukan dalam paket Skill.`,
        path: file.path,
      });
    }
  }
  const specFlavor =
    document.frontmatter["metadata"] != null
      ? "openai"
      : document.frontmatter["compatibility"] != null
        ? "anthropic"
        : "generic";
  const package_: SkillPackage = {
    files: converted,
    rootChecksum: rootChecksum(converted),
    specFlavor,
    validation: {
      status: warnings.length ? "warning" : "valid",
      errors: [],
      warnings,
    },
  };
  return {
    package: package_,
    bytesByPath: new Map(files.map((file) => [file.path.normalize("NFC"), file.bytes])),
  };
}
