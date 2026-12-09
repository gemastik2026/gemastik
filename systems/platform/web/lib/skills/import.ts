import { randomUUID } from "node:crypto";
import { parseSkillUploadWithBytes } from "./archive";
import { validatePackageFilesWithBytes, type RawSkillFile } from "./validator";
import type {
  SkillFileOrigin,
  SkillImportPreview,
  SkillPackage,
  SkillPackageFile,
  SkillWorkingFile,
} from "./types";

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

export async function inspectSkillImport(file: File): Promise<SkillImportPreview> {
  const ext = getExtension(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const importId = randomUUID();

  if (ext === ".skill" || ext === ".md") {
    const { package: pkg } = await parseSkillUploadWithBytes({ fileName: file.name, bytes });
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
    const { package: pkg } = await parseSkillUploadWithBytes({ fileName: file.name, bytes });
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
  // Validate the uploaded source format before merging working files.
  await inspectSkillImport(sourceFile);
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
