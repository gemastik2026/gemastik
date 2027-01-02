import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";

export const PREVIEW_CACHE_EXPORT_MAGIC = Buffer.from("GMCACHE1", "ascii");
export const PREVIEW_CACHE_EXPORT_DEVICE = "/dev/disk/by-id/virtio-gemastik-export";
export const PREVIEW_CACHE_INPUT_ROOT = "/run/gemastik-preview/cache-input";

const TYPE_END = 0;
const TYPE_TARGET_BEGIN = 1;
const TYPE_FILE = 2;
const TYPE_TARGET_END = 3;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 4096;
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 ** 3;
const DEFAULT_MAX_FILES = 100_000;
const DEFAULT_MAX_TARGETS = 64;
const CHUNK_BYTES = 1024 * 1024;

export class PreviewCacheFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewCacheFormatError";
  }
}

export interface PreviewCacheFileEntry {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface GuestPreviewCacheWriteTarget {
  slug: string;
  exportDirectory: string;
  metadata: Record<string, unknown>;
}

export interface ImportedPreviewCacheTarget {
  slug: string;
  metadata: Record<string, unknown>;
  directory: string;
  files: PreviewCacheFileEntry[];
  totalBytes: number;
}

export interface PreviewCacheExportLimits {
  maxTotalBytes?: number | undefined;
  maxFiles?: number | undefined;
  maxTargets?: number | undefined;
}

function fail(message: string): never {
  throw new PreviewCacheFormatError(message);
}

export function openPreviewCacheFile(file: string): { fd: number; size: number } {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("Berkas cache harus merupakan berkas reguler");
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateSlug(value: unknown): string {
  if (typeof value !== "string" || !SLUG_PATTERN.test(value)) {
    fail(`Slug target cache ekspor tidak valid: ${String(value)}`);
  }
  return value;
}

function normalizeEntryPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) fail("Path berkas cache tidak valid");
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail(`Path berkas cache tidak aman: ${value}`);
  }
  return normalized;
}

function collectFiles(
  root: string,
  relative = "",
): Array<{ path: string; absolute: string; size: number }> {
  const absolute = relative ? path.join(root, ...relative.split("/")) : root;
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) fail(`Simbolik tautan tidak diizinkan pada ekspor cache: ${relative}`);
  if (stat.isFile()) {
    return [{ path: normalizeEntryPath(relative), absolute, size: stat.size }];
  }
  if (!stat.isDirectory()) fail(`Jenis berkas cache tidak didukung: ${relative || root}`);
  const result: Array<{ path: string; absolute: string; size: number }> = [];
  for (const name of [...readdirSync(absolute)].sort()) {
    result.push(...collectFiles(root, relative ? `${relative}/${name}` : name));
  }
  return result;
}

function writeBufferAt(fd: number, buffer: Buffer, position: number): number {
  let written = 0;
  while (written < buffer.length) {
    const bytes = writeSync(fd, buffer, written, buffer.length - written, position + written);
    if (bytes <= 0) fail("Gagal menulis ekspor cache ke disk");
    written += bytes;
  }
  return position + buffer.length;
}

function u16(value: number): Buffer {
  const result = Buffer.allocUnsafe(2);
  result.writeUInt16BE(value, 0);
  return result;
}

function u32(value: number): Buffer {
  const result = Buffer.allocUnsafe(4);
  result.writeUInt32BE(value, 0);
  return result;
}

function u64(value: number): Buffer {
  const result = Buffer.allocUnsafe(8);
  result.writeBigUInt64BE(BigInt(value), 0);
  return result;
}

export function writeGuestPreviewCacheExport(
  devicePath: string,
  targets: readonly GuestPreviewCacheWriteTarget[],
): void {
  if (!path.isAbsolute(devicePath)) fail("Path perangkat ekspor cache wajib absolut");
  if (targets.length > DEFAULT_MAX_TARGETS) fail("Jumlah target ekspor cache melebihi batas");
  const seenSlugs = new Set<string>();
  let fd: number | undefined;
  try {
    fd = openSync(devicePath, "r+");
    let position = writeBufferAt(fd, PREVIEW_CACHE_EXPORT_MAGIC, 0);
    for (const target of targets) {
      const slug = validateSlug(target.slug);
      if (seenSlugs.has(slug)) fail(`Target ekspor cache duplikat: ${slug}`);
      seenSlugs.add(slug);
      const metadataBuffer = Buffer.from(JSON.stringify(target.metadata), "utf8");
      if (metadataBuffer.length === 0 || metadataBuffer.length > MAX_METADATA_BYTES) {
        fail(`Metadata ekspor cache tidak valid untuk ${slug}`);
      }
      const slugBuffer = Buffer.from(slug, "ascii");
      position = writeBufferAt(fd, Buffer.from([TYPE_TARGET_BEGIN]), position);
      position = writeBufferAt(fd, u16(slugBuffer.length), position);
      position = writeBufferAt(fd, slugBuffer, position);
      position = writeBufferAt(fd, u32(metadataBuffer.length), position);
      position = writeBufferAt(fd, metadataBuffer, position);
      if (!existsSync(target.exportDirectory)) {
        fail(`Direktori ekspor cache tidak ditemukan: ${slug}`);
      }
      const directoryStat = lstatSync(target.exportDirectory);
      if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
        fail(`Direktori ekspor cache harus direktori reguler: ${slug}`);
      }
      const files = collectFiles(target.exportDirectory);
      if (files.length === 0) fail(`Ekspor cache kosong untuk ${slug}`);
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
      for (const file of files) {
        const pathBuffer = Buffer.from(file.path, "utf8");
        if (pathBuffer.length === 0 || pathBuffer.length > MAX_PATH_BYTES) {
          fail(`Path ekspor cache terlalu panjang: ${file.path.slice(0, 120)}`);
        }
        const input = openPreviewCacheFile(file.absolute);
        try {
          if (input.size !== file.size) fail(`Berkas ekspor cache berubah: ${file.path}`);
          position = writeBufferAt(fd, Buffer.from([TYPE_FILE]), position);
          position = writeBufferAt(fd, u16(pathBuffer.length), position);
          position = writeBufferAt(fd, pathBuffer, position);
          position = writeBufferAt(fd, u64(input.size), position);
          let remaining = input.size;
          while (remaining > 0) {
            const wanted = Math.min(remaining, chunk.length);
            const bytes = readSync(input.fd, chunk, 0, wanted, null);
            if (bytes <= 0) fail(`Berkas ekspor cache berubah saat dibaca: ${file.path}`);
            position = writeBufferAt(fd, chunk.subarray(0, bytes), position);
            remaining -= bytes;
          }
        } finally {
          closeSync(input.fd);
        }
      }
      position = writeBufferAt(fd, Buffer.from([TYPE_TARGET_END]), position);
    }
    writeBufferAt(fd, Buffer.from([TYPE_END]), position);
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

interface SequentialReader {
  position: number;
  size: number;
  fd: number;
}

function readExact(reader: SequentialReader, length: number): Buffer {
  if (length < 0 || reader.position + length > reader.size) {
    fail("Ekspor cache terpotong");
  }
  const result = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const bytes = readSync(reader.fd, result, filled, length - filled, reader.position + filled);
    if (bytes <= 0) fail("Ekspor cache terpotong");
    filled += bytes;
  }
  reader.position += length;
  return result;
}

function readByte(reader: SequentialReader): number {
  return readExact(reader, 1).readUInt8(0);
}

function readU16(reader: SequentialReader): number {
  return readExact(reader, 2).readUInt16BE(0);
}

function readU32(reader: SequentialReader): number {
  return readExact(reader, 4).readUInt32BE(0);
}

function readU64(reader: SequentialReader): number {
  const value = readExact(reader, 8).readBigUInt64BE(0);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail("Ukuran berkas cache terlalu besar");
  return Number(value);
}

function parseMetadata(buffer: Buffer, slug: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString("utf8")) as unknown;
  } catch {
    fail(`Metadata ekspor cache bukan JSON valid untuk ${slug}`);
  }
  if (!isRecord(parsed)) fail(`Metadata ekspor cache tidak valid untuk ${slug}`);
  const imageDigest = parsed["imageDigest"];
  if (typeof imageDigest !== "string" || !IMAGE_DIGEST_PATTERN.test(imageDigest)) {
    fail(`Digest image pada metadata ekspor cache tidak valid untuk ${slug}`);
  }
  return parsed;
}

function readSourceFileToDestination(
  reader: SequentialReader,
  destination: string,
  size: number,
): { sha256: string; sizeBytes: number } {
  const hash = createHash("sha256");
  const output = openSync(destination, "wx", 0o600);
  const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(1, size)));
  let remaining = size;
  try {
    while (remaining > 0) {
      const wanted = Math.min(remaining, chunk.length);
      if (reader.position + wanted > reader.size)
        fail("Ekspor cache terpotong saat membaca berkas");
      const bytes = readSync(reader.fd, chunk, 0, wanted, reader.position);
      if (bytes <= 0) fail("Ekspor cache terpotong saat membaca berkas");
      reader.position += bytes;
      hash.update(chunk.subarray(0, bytes));
      let written = 0;
      while (written < bytes) {
        const out = writeSync(output, chunk, written, bytes - written);
        if (out <= 0) fail("Gagal menulis berkas ekspor cache");
        written += out;
      }
      remaining -= bytes;
    }
    fsyncSync(output);
  } finally {
    closeSync(output);
  }
  return { sha256: hash.digest("hex"), sizeBytes: size };
}

export function importGuestPreviewCacheExport(
  rawFile: string,
  destinationRoot: string,
  limits: PreviewCacheExportLimits = {},
): ImportedPreviewCacheTarget[] {
  if (!path.isAbsolute(rawFile) || !path.isAbsolute(destinationRoot)) {
    fail("Path ekspor dan tujuan cache wajib absolut");
  }
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxFiles = limits.maxFiles ?? DEFAULT_MAX_FILES;
  const maxTargets = limits.maxTargets ?? DEFAULT_MAX_TARGETS;
  mkdirSync(destinationRoot, { recursive: true, mode: 0o700 });
  const resultingDirectories: string[] = [];
  const imported: ImportedPreviewCacheTarget[] = [];
  let totalBytes = 0;
  let totalFiles = 0;
  const reader: SequentialReader = { ...openPreviewCacheFile(rawFile), position: 0 };
  try {
    const magic = readExact(reader, PREVIEW_CACHE_EXPORT_MAGIC.length);
    if (!magic.equals(PREVIEW_CACHE_EXPORT_MAGIC)) fail("Magic ekspor cache tidak dikenal");
    let active: {
      slug: string;
      metadata: Record<string, unknown>;
      directory: string;
      files: PreviewCacheFileEntry[];
      seenPaths: Set<string>;
    } | null = null;
    for (;;) {
      if (reader.position >= reader.size) fail("Ekspor cache tidak memiliki penanda akhir");
      const type = readByte(reader);
      if (type === TYPE_END) {
        if (active !== null) fail(`Target ekspor cache belum ditutup: ${active.slug}`);
        break;
      }
      if (type === TYPE_TARGET_BEGIN) {
        if (active !== null) fail("Target ekspor cache bertumpuk");
        if (imported.length >= maxTargets) fail("Jumlah target ekspor cache melebihi batas");
        const slugLength = readU16(reader);
        if (slugLength === 0 || slugLength > 80) fail("Slug target ekspor cache tidak valid");
        const slug = validateSlug(readExact(reader, slugLength).toString("ascii"));
        if (imported.some((entry) => entry.slug === slug)) {
          fail(`Target ekspor cache duplikat: ${slug}`);
        }
        const metadataLength = readU32(reader);
        if (metadataLength === 0 || metadataLength > MAX_METADATA_BYTES) {
          fail(`Metadata ekspor cache tidak valid untuk ${slug}`);
        }
        const metadata = parseMetadata(readExact(reader, metadataLength), slug);
        const directory = path.join(destinationRoot, slug);
        if (existsSync(directory)) fail(`Direktori impor cache sudah ada: ${slug}`);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        resultingDirectories.push(directory);
        active = { slug, metadata, directory, files: [], seenPaths: new Set() };
        continue;
      }
      if (type === TYPE_FILE) {
        if (active === null) fail("Berkas ekspor cache di luar target");
        if (totalFiles >= maxFiles) fail("Jumlah berkas ekspor cache melebihi batas");
        const pathLength = readU16(reader);
        if (pathLength === 0 || pathLength > MAX_PATH_BYTES) {
          fail("Panjang path ekspor cache tidak valid");
        }
        const relative = normalizeEntryPath(readExact(reader, pathLength).toString("utf8"));
        if (active.seenPaths.has(relative)) fail(`Path ekspor cache duplikat: ${relative}`);
        active.seenPaths.add(relative);
        const size = readU64(reader);
        if (size > maxTotalBytes || totalBytes + size > maxTotalBytes) {
          fail("Ukuran total ekspor cache melebihi batas");
        }
        const target = path.resolve(active.directory, ...relative.split("/"));
        const relativeCheck = path.relative(active.directory, target);
        if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
          fail(`Path ekspor cache keluar dari target: ${relative}`);
        }
        mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        const written = readSourceFileToDestination(reader, target, size);
        totalBytes += size;
        totalFiles += 1;
        active.files.push({
          path: relative,
          sha256: written.sha256,
          sizeBytes: written.sizeBytes,
        });
        continue;
      }
      if (type === TYPE_TARGET_END) {
        if (active === null) fail("Penutup target ekspor cache tanpa target");
        if (active.files.length === 0) fail(`Target ekspor cache kosong: ${active.slug}`);
        imported.push({
          slug: active.slug,
          metadata: active.metadata,
          directory: active.directory,
          files: active.files.sort((left, right) => left.path.localeCompare(right.path)),
          totalBytes: active.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        });
        active = null;
        continue;
      }
      fail(`Jenis rekaman ekspor cache tidak dikenal: ${String(type)}`);
    }
    for (const target of imported) {
      for (const file of target.files) {
        if (!SHA256_PATTERN.test(file.sha256)) fail("Digest berkas ekspor cache tidak valid");
      }
    }
    return imported;
  } catch (error) {
    for (const directory of resultingDirectories) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        void 0;
      }
    }
    try {
      rmSync(destinationRoot, { recursive: true, force: true });
    } catch {
      void 0;
    }
    throw error;
  } finally {
    closeSync(reader.fd);
  }
}

export function verifyImportedTargetRegular(target: ImportedPreviewCacheTarget): void {
  const rootStat = lstatSync(target.directory);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    fail("Direktori target impor cache tidak valid");
  }
  for (const file of target.files) {
    const absolute = path.join(target.directory, ...file.path.split("/"));
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.sizeBytes) {
      fail(`Berkas target impor cache tidak valid: ${file.path}`);
    }
  }
}
