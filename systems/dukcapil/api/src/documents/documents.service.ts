import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppConfig } from "../config/configuration";
import type { DocumentInputDto } from "../integration/integration.dto";

const MAX_DOCUMENT_BYTES = 10_485_760;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_RE = /^[0-9a-fA-F]{64}$/;

export interface StoredDocument {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  document_id?: string | undefined;
  storage_key?: string | undefined;
  sha256?: string | undefined;
}

export class DocumentInputError extends Error {}

function safePath(root: string, storageKey: string): string | null {
  const absoluteRoot = resolve(root);
  const candidate = resolve(absoluteRoot, storageKey);
  const child = relative(absoluteRoot, candidate);
  if (child === "" || child.startsWith("..") || isAbsolute(child)) return null;
  return candidate;
}

function decode(document: DocumentInputDto): Buffer {
  if (
    (document.data === undefined || document.data === null) !==
    (document.sha256 === undefined || document.sha256 === null)
  ) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  if (
    document.data === undefined ||
    document.data === null ||
    document.sha256 === undefined ||
    document.sha256 === null
  ) {
    return Buffer.alloc(0);
  }
  if (!BASE64_RE.test(document.data) || !SHA256_RE.test(document.sha256)) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  const content = Buffer.from(document.data, "base64");
  if (
    content.length === 0 ||
    content.length > MAX_DOCUMENT_BYTES ||
    content.length !== document.size_bytes
  ) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  const digest = createHash("sha256").update(content).digest("hex");
  if (digest !== document.sha256.toLowerCase()) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  return content;
}

@Injectable()
export class DocumentsService {
  readonly root: string;

  constructor(configService: ConfigService) {
    this.root = configService.getOrThrow<AppConfig>("app").DUKCAPIL_DOCUMENT_STORAGE_DIR;
  }

  async ensureStorage(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  async persist(applicationId: string, documents: DocumentInputDto[]): Promise<StoredDocument[]> {
    await this.ensureStorage();
    const stored: StoredDocument[] = [];
    try {
      for (const document of documents) {
        const metadata: StoredDocument = {
          field_key: document.field_key,
          filename: document.filename,
          mime_type: document.mime_type,
          size_bytes: document.size_bytes,
        };
        if (
          (document.data === undefined || document.data === null) &&
          (document.sha256 === undefined || document.sha256 === null)
        ) {
          stored.push(metadata);
          continue;
        }

        const content = decode(document);
        const documentId = randomUUID();
        const storageKey = `${applicationId}/${documentId}`;
        const destination = safePath(this.root, storageKey);
        if (destination === null) throw new DocumentInputError("Berkas tidak valid");
        await mkdir(dirname(destination), { recursive: true });
        const temporaryName = join(dirname(destination), `.${documentId}.tmp`);
        try {
          await writeFile(temporaryName, content);
          await rename(temporaryName, destination);
        } catch {
          await unlink(temporaryName).catch(() => undefined);
          throw new DocumentInputError("Berkas tidak dapat disimpan");
        }
        stored.push({
          ...metadata,
          document_id: documentId,
          storage_key: storageKey,
          sha256: String(document.sha256).toLowerCase(),
        });
      }
    } catch (error) {
      await this.remove(stored);
      if (error instanceof DocumentInputError) throw error;
      throw new DocumentInputError("Berkas tidak dapat disimpan");
    }
    return stored;
  }

  async remove(documents: StoredDocument[]): Promise<void> {
    for (const document of documents) {
      if (!document.storage_key) continue;
      const path = safePath(this.root, document.storage_key);
      if (!path) continue;
      await unlink(path).catch(() => undefined);
    }
  }

  resolveDocument(document: StoredDocument): string | null {
    if (!document.storage_key) return null;
    return safePath(this.root, document.storage_key);
  }
}
