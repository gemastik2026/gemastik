import { TextDecoder } from "node:util";
import { parseSkillMarkdown } from "./skill-md";
import { rootChecksum, sha256 } from "./checksum";
import { SkillPackageError } from "./errors";
import { SKILL_PACKAGE_LIMITS, skillValidationResultSchema } from "./schema";
import type { SkillPackage, SkillPackageFile, SkillValidationIssue } from "./types";

export { skillValidationResultSchema };

export type RawSkillFile = { id: string; path: string; bytes: Uint8Array };

const KNOWN_FRONTMATTER = new Set(["name", "description", "license", "compatibility", "metadata"]);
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

function validateRawFileSet(rawFiles: RawSkillFile[]) {
  if (rawFiles.length > SKILL_PACKAGE_LIMITS.files) throw new SkillPackageError("FILE_COUNT", "Paket melebihi 500 file.");
  const seen = new Set<string>();
  let expandedBytes = 0;
  return rawFiles.map((file) => {
    const path = file.path.replaceAll("\\", "/");
    if (path.includes("\0")) throw new SkillPackageError("NUL_PATH", "Path mengandung NUL.", path);
    if (path.startsWith("/")) throw new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", path);
    if (/^[a-zA-Z]:\//.test(path)) throw new SkillPackageError("DRIVE_PREFIX", "Drive prefix ditolak.", path);
    const segments = path.split("/");
    if (segments.includes("..")) throw new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", path);
    if (segments.includes("")) throw new SkillPackageError("EMPTY_SEGMENT", "Segmen path kosong ditolak.", path);
    if (segments.length > SKILL_PACKAGE_LIMITS.pathSegments) throw new SkillPackageError("PATH_DEPTH", "Kedalaman path melebihi 20 segmen.", path);
    const normalizedPath = path.normalize("NFC");
    const collisionKey = normalizedPath.toLocaleLowerCase("en-US");
    if (seen.has(collisionKey)) {
      throw new SkillPackageError("DUPLICATE_PATH", "Path terduplikasi setelah normalisasi.", normalizedPath);
    }
    seen.add(collisionKey);
    expandedBytes += file.bytes.byteLength;
    if (expandedBytes > SKILL_PACKAGE_LIMITS.expandedBytes) {
      throw new SkillPackageError("EXPANDED_SIZE", "Paket melebihi 100 MB.");
    }
    return { ...file, path: normalizedPath };
  });
}

function normalizeOneWrapper(files: RawSkillFile[]) {
  const roots = new Set(files.map((file) => file.path.split("/")[0]));
  const rootSkill = files.some((file) => file.path === "SKILL.md");
  if (rootSkill || roots.size !== 1 || files.some((file) => !file.path.includes("/"))) return files;
  const wrapper = [...roots][0];
  return files.map((file) => ({ ...file, path: file.path.slice(wrapper.length + 1) }));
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

export function validatePackageFiles(rawFiles: RawSkillFile[]): SkillPackage {
  return validatePackageFilesWithBytes(rawFiles).package;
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
  const document = parseSkillMarkdown(skillFile.text);
  for (const key of Object.keys(document.frontmatter)) {
    if (!KNOWN_FRONTMATTER.has(key)) {
      warnings.push({ code: "UNKNOWN_FRONTMATTER", message: `Frontmatter '${key}' dipertahankan sebagai metadata kompatibilitas.`, path: "SKILL.md" });
    }
  }
  const specFlavor = document.frontmatter.metadata != null
    ? "openai"
    : document.frontmatter.compatibility != null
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
