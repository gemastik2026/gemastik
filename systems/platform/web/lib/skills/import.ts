import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { parseSkillUploadWithBytes } from "./archive";
import { SKILL_PACKAGE_LIMITS } from "./schema";
import { validatePackageFilesWithBytes, type RawSkillFile } from "./validator";
import { SkillPackageError } from "./errors";
import type { SkillFileOrigin, SkillImportPreview, SkillPackage, SkillPackageFile, SkillWorkingFile } from "./types";

export class UnsupportedFormatError extends Error {
  constructor(format: string) {
    super(`Format tidak didukung: ${format}`);
    this.name = "UnsupportedFormatError";
  }
}

function getExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return "";
  return fileName.slice(dot).toLowerCase();
}

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

export async function inspectSkillImport(file: File): Promise<SkillImportPreview> {
  const ext = getExtension(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const importId = randomUUID();

  if (ext === ".skill" || ext === ".md") {
    if (bytes.byteLength > SKILL_PACKAGE_LIMITS.archiveBytes) {
      throw new SkillPackageError("ARCHIVE_SIZE", "File melebihi 20 MB.");
    }
    let text: string;
    try {
      text = TEXT_DECODER.decode(bytes);
    } catch {
      throw new SkillPackageError("SKILL_MD_BINARY", "File harus berupa UTF-8 text.", file.name);
    }
    text = text.replace(/\r\n/g, "\n");
    const rawFiles: RawSkillFile[] = [{ id: randomUUID(), path: "SKILL.md", bytes: Buffer.from(text, "utf8") }];
    const { package: pkg } = validatePackageFilesWithBytes(rawFiles);
    const checksum = pkg.files[0].checksum;
    const origin: SkillFileOrigin = { kind: "import", importId, sourcePath: file.name, checksum };
    const workingFiles: SkillWorkingFile[] = pkg.files.map((f) => ({ ...f, origin }));
    return {
      importId,
      kind: "entrypoint",
      files: workingFiles,
      validation: pkg.validation,
      rootChecksum: pkg.rootChecksum,
    };
  }

  if (ext === ".zip") {
    const { package: pkg, bytesByPath } = await parseSkillUploadWithBytes({ fileName: file.name, bytes });
    const workingFiles: SkillWorkingFile[] = pkg.files.map((f) => ({
      ...f,
      origin: { kind: "import", importId, sourcePath: file.name, checksum: f.checksum },
    }));
    return {
      importId,
      kind: "package",
      files: workingFiles,
      validation: pkg.validation,
      rootChecksum: pkg.rootChecksum,
    };
  }

  throw new UnsupportedFormatError(ext || "(tanpa ekstensi)");
}

export async function resolveSkillImport(
  importId: string,
  sourceFile: File,
  workingFiles: SkillWorkingFile[],
  existingFiles: SkillPackageFile[],
): Promise<SkillPackage> {
  const preview = await inspectSkillImport(sourceFile);
  const merged: SkillPackageFile[] = [...existingFiles];
  for (const wf of workingFiles) {
    const idx = merged.findIndex((f) => f.path === wf.path);
    const { origin: _origin, ...rest } = wf;
    if (idx >= 0) {
      merged[idx] = rest;
    } else {
      merged.push(rest);
    }
  }
  const rawFiles: RawSkillFile[] = merged.map((f) => ({
    id: f.id,
    path: f.path,
    bytes: f.isText && f.text !== null ? Buffer.from(f.text, "utf8") : Buffer.alloc(0),
  }));
  const { package: pkg } = validatePackageFilesWithBytes(rawFiles);
  return pkg;
}
