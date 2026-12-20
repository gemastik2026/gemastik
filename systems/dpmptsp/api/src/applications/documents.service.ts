import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { AppConfig } from "../config/configuration";
import type { DocumentInputDto } from "./applications.dto";

const MAX_DOCUMENT_BYTES = 10_485_760;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_RE = /^[0-9a-fA-F]{64}$/;

export type StoredDocument = {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  document_id?: string | undefined;
  storage_key?: string | undefined;
  sha256?: string | undefined;
};

export class DocumentInputError extends Error {}

function safeMetadata(document: DocumentInputDto): StoredDocument {
  return {
    field_key: document.field_key,
    filename: document.filename,
    mime_type: document.mime_type,
    size_bytes: document.size_bytes,
  };
}

function decodeDocument(document: DocumentInputDto): Buffer {
  const hasData = document.data !== undefined;
  const hasChecksum = document.sha256 !== undefined;
  if (hasData !== hasChecksum) throw new DocumentInputError("Berkas tidak valid");
  if (!hasData || !hasChecksum) return Buffer.alloc(0);
  const encoded = document.data ?? "";
  const checksum = document.sha256 ?? "";
  if (!BASE64_RE.test(encoded) || encoded.length % 4 !== 0 || !SHA256_RE.test(checksum)) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  const content = Buffer.from(encoded, "base64");
  if (
    content.length === 0 ||
    content.length > MAX_DOCUMENT_BYTES ||
    content.length !== document.size_bytes
  ) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  const digest = createHash("sha256").update(content).digest("hex");
  if (digest !== checksum.toLowerCase()) {
    throw new DocumentInputError("Berkas tidak valid");
  }
  return content;
}

@Injectable()
export class DocumentsService {
  readonly root: string;

  constructor(configService: ConfigService) {
    this.root = resolve(configService.getOrThrow<AppConfig>("app").documentStorageDir);
  }

  private safePath(storageKey: string): string | null {
    const candidate = resolve(this.root, storageKey);
    if (candidate === this.root || !candidate.startsWith(`${this.root}${sep}`)) return null;
    return candidate;
  }

  async persist(applicationId: string, documents: DocumentInputDto[]): Promise<StoredDocument[]> {
    await fs.mkdir(this.root, { recursive: true });
    const stored: StoredDocument[] = [];
    try {
      for (const document of documents) {
        const metadata = safeMetadata(document);
        if (document.data === undefined && document.sha256 === undefined) {
          stored.push(metadata);
          continue;
        }

        const content = decodeDocument(document);
        const documentId = randomUUID();
        const storageKey = `${applicationId}/${documentId}`;
        const destination = this.safePath(storageKey);
        if (!destination) throw new DocumentInputError("Berkas tidak valid");
        await fs.mkdir(dirname(destination), { recursive: true });
        const temporary = join(
          dirname(destination),
          `.${documentId}.${randomUUID().replaceAll("-", "")}.tmp`,
        );
        const handle = await fs.open(temporary, "wx");
        try {
          await handle.writeFile(content);
          await handle.sync();
        } finally {
          await handle.close();
        }
        try {
          await fs.rename(temporary, destination);
        } catch (error) {
          await fs.rm(temporary, { force: true }).catch(() => undefined);
          throw error;
        }
        stored.push({
          ...metadata,
          document_id: documentId,
          storage_key: storageKey,
          sha256: (document.sha256 ?? "").toLowerCase(),
        });
      }
      return stored;
    } catch (error) {
      await this.remove(stored);
      if (error instanceof DocumentInputError) throw error;
      throw new DocumentInputError("Berkas tidak dapat disimpan");
    }
  }

  async remove(documents: StoredDocument[]): Promise<void> {
    for (const document of documents) {
      if (!document.storage_key) continue;
      const path = this.safePath(document.storage_key);
      if (!path) continue;
      await fs.rm(path, { force: true }).catch(() => undefined);
    }
  }

  pathFor(document: StoredDocument): string | null {
    if (!document.storage_key) return null;
    return this.safePath(document.storage_key);
  }
}
