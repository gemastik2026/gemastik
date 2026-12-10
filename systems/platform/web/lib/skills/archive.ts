import { randomUUID } from "node:crypto";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { SKILL_PACKAGE_LIMITS } from "./schema";
import { validatePackageFilesWithBytes, type RawSkillFile } from "./validator";
import { SkillPackageError } from "./errors";
import { parseCompatibleSkillMarkdown } from "./skill-md";
import { stringify } from "yaml";

export type SkillUploadInput = { fileName: string; bytes: Uint8Array };

function normalizedCollisionKey(path: string) {
  return path.normalize("NFC").toLocaleLowerCase("en-US");
}

// yauzl's typings declare callback values as always present even though the
// runtime leaves them `undefined` when an error occurred.
function maybe<T>(value: T): T | undefined {
  return value;
}

function assertPath(path: string) {
  if (path.includes("\0")) throw new SkillPackageError("NUL_PATH", "Path mengandung NUL.", path);
  if (path.startsWith("/"))
    throw new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", path);
  if (/^[a-zA-Z]:[\\/]/.test(path))
    throw new SkillPackageError("DRIVE_PREFIX", "Drive prefix ditolak.", path);
  const segments = path.replaceAll("\\", "/").split("/");
  if (segments.includes(".."))
    throw new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", path);
  if (segments.includes(""))
    throw new SkillPackageError("EMPTY_SEGMENT", "Segmen path kosong ditolak.", path);
  if (segments.length > SKILL_PACKAGE_LIMITS.pathSegments) {
    throw new SkillPackageError("PATH_DEPTH", "Kedalaman path melebihi 20 segmen.", path);
  }
}

function unixType(entry: Entry) {
  return (entry.externalFileAttributes >>> 16) & 0o170000;
}

function assertRegular(entry: Entry) {
  const directory = /\/$/.test(entry.fileName);
  const type = unixType(entry);
  if (directory) return false;
  if (type !== 0 && type !== 0o100000) {
    throw new SkillPackageError(
      "NON_REGULAR_ENTRY",
      "Archive berisi entry non-file.",
      entry.fileName,
    );
  }
  return true;
}

function openArchive(bytes: Uint8Array) {
  return new Promise<ZipFile>((resolve, reject) => {
    try {
      yauzl.fromBuffer(
        Buffer.from(bytes),
        {
          lazyEntries: true,
          decodeStrings: true,
          validateEntrySizes: true,
        },
        (error, file) => {
          const zipFile = maybe(file);
          if (error || !zipFile) {
            const message = error?.message ?? "";
            if (/invalid relative path/i.test(message)) {
              reject(new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", null));
            } else if (/absolute path/i.test(message)) {
              reject(new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", null));
            } else {
              reject(error ?? new Error("ZIP tidak dapat dibuka."));
            }
          } else {
            resolve(zipFile);
          }
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/invalid relative path/i.test(message)) {
        reject(new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", null));
      } else if (/absolute path/i.test(message)) {
        reject(new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", null));
      } else {
        reject(error instanceof Error ? error : new Error("ZIP tidak dapat dibuka."));
      }
    }
  });
}

function readEntry(zip: ZipFile, entry: Entry) {
  return new Promise<Buffer>((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      const readable = maybe(stream);
      if (error || !readable) {
        reject(error ?? new Error("Entry ZIP tidak dapat dibaca."));
        return;
      }
      const chunks: Buffer[] = [];
      readable.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      readable.on("error", reject);
      readable.on("end", () => {
        resolve(Buffer.concat(chunks));
      });
    });
  });
}

async function readZip(bytes: Uint8Array): Promise<RawSkillFile[]> {
  if (bytes.byteLength > SKILL_PACKAGE_LIMITS.archiveBytes) {
    throw new SkillPackageError("ARCHIVE_SIZE", "Arsip melebihi 50 MB.");
  }
  const zip = await openArchive(bytes);
  const files: RawSkillFile[] = [];
  const seen = new Set<string>();
  let expandedBytes = 0;
  return await new Promise<RawSkillFile[]>((resolve, reject) => {
    const fail = (error: unknown) => {
      zip.close();
      const message = error instanceof Error ? error.message : "";
      if (/invalid relative path/i.test(message)) {
        reject(new SkillPackageError("PATH_TRAVERSAL", "Path traversal ditolak.", null));
        return;
      }
      if (/absolute path/i.test(message)) {
        const pathMatch = message.match(/absolute path: (.+)$/);
        const extractedPath = pathMatch?.[1] ?? "";
        if (/^[a-zA-Z]:[\\/]/.test(extractedPath)) {
          reject(new SkillPackageError("DRIVE_PREFIX", "Drive prefix ditolak.", null));
          return;
        }
        reject(new SkillPackageError("ABSOLUTE_PATH", "Path absolut ditolak.", null));
        return;
      }
      reject(error instanceof Error ? error : new Error("ZIP tidak dapat dibuka."));
    };
    zip.on("error", fail);
    zip.on("entry", (entry: Entry) => {
      void (async () => {
        try {
          const path = entry.fileName.replaceAll("\\", "/");
          if (!assertRegular(entry)) {
            zip.readEntry();
            return;
          }
          assertPath(path);
          const key = normalizedCollisionKey(path);
          if (seen.has(key))
            throw new SkillPackageError(
              "DUPLICATE_PATH",
              "Path terduplikasi setelah normalisasi.",
              path,
            );
          seen.add(key);
          if (files.length + 1 > SKILL_PACKAGE_LIMITS.files)
            throw new SkillPackageError("FILE_COUNT", "Paket melebihi 500 file.");
          if (entry.uncompressedSize > SKILL_PACKAGE_LIMITS.maxFileBytes)
            throw new SkillPackageError("FILE_SIZE", "Satu file melebihi 25 MB.", path);
          expandedBytes += entry.uncompressedSize;
          if (expandedBytes > SKILL_PACKAGE_LIMITS.expandedBytes)
            throw new SkillPackageError("EXPANDED_SIZE", "Hasil ekstraksi melebihi 100 MB.");
          const body = await readEntry(zip, entry);
          if (body.byteLength !== entry.uncompressedSize)
            throw new SkillPackageError("ENTRY_SIZE", "Ukuran entry ZIP tidak cocok.", path);
          files.push({ id: randomUUID(), path, bytes: body });
          zip.readEntry();
        } catch (error) {
          fail(error);
        }
      })();
    });
    zip.on("end", () => {
      resolve(files);
    });
    zip.readEntry();
  });
}

function generatedOpenAiYaml(markdown: Uint8Array): Uint8Array | null {
  try {
    const projection = parseCompatibleSkillMarkdown(
      new TextDecoder("utf-8", { fatal: true }).decode(markdown),
    );
    const name = projection.document.frontmatter.name;
    // Keep the generated metadata inside the contract enforced by the
    // validator: display_name <= 64 and short_description 25..64 characters.
    const displayName = name.slice(0, 64) || "Skill";
    const shortDescription = `Gunakan Skill ${name} untuk bantuan terarah.`.slice(0, 64);
    return new TextEncoder().encode(
      stringify(
        {
          interface: {
            display_name: displayName,
            short_description:
              shortDescription.length >= 25
                ? shortDescription
                : "Buat dan perbarui Skill secara terarah.",
            default_prompt: `Gunakan $${name} untuk menyelesaikan tugas ini.`,
          },
        },
        { lineWidth: 0 },
      ),
    );
  } catch {
    return null;
  }
}

export async function parseSkillUpload(input: SkillUploadInput) {
  return (await parseSkillUploadWithBytes(input)).package;
}

export async function parseSkillUploadWithBytes(input: SkillUploadInput) {
  let rawFiles: RawSkillFile[];
  if (input.fileName === "SKILL.md" || /\.(?:md|skill)$/i.test(input.fileName)) {
    if (input.bytes.byteLength > SKILL_PACKAGE_LIMITS.maxFileBytes) {
      throw new SkillPackageError("FILE_SIZE", "Satu file melebihi 25 MB.", "SKILL.md");
    }
    rawFiles = [{ id: randomUUID(), path: "SKILL.md", bytes: Buffer.from(input.bytes) }];
    const metadata = generatedOpenAiYaml(input.bytes);
    if (metadata) rawFiles.push({ id: randomUUID(), path: "agents/openai.yaml", bytes: metadata });
  } else if (/\.zip$/i.test(input.fileName)) {
    rawFiles = await readZip(input.bytes);
  } else {
    throw new SkillPackageError("UPLOAD_TYPE", "Pilih SKILL.md, .md, .zip, atau .skill.");
  }
  const validated = validatePackageFilesWithBytes(rawFiles);
  return validated;
}
