import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Response } from "express";
import { PpidHttpError } from "../common/errors";
import type { AppConfig } from "../config/configuration";
import type { ValidatedUpload } from "./upload-policies";

export type StoredUpload = {
  storagePath: string;
  physicalPath: string;
};

@Injectable()
export class UploadsService {
  private readonly root: string;

  constructor(configService: ConfigService) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.root = resolve(config.UPLOAD_DIR);
  }

  async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  async saveUpload(
    upload: ValidatedUpload,
    recordId: number,
    jenis: string,
    collection: "applications" | "objections" = "applications",
  ): Promise<StoredUpload> {
    const relativeDirectory = `${collection}/${String(recordId)}`;
    const targetDirectory = resolve(this.root, relativeDirectory);
    if (!this.isInsideRoot(targetDirectory)) {
      throw new PpidHttpError(500, "Direktori upload berada di luar UPLOAD_DIR");
    }
    await mkdir(targetDirectory, { recursive: true });

    const storedName = `${jenis}_${randomUUID().replaceAll("-", "").slice(0, 8)}_${upload.originalName}`;
    const physicalPath = resolve(targetDirectory, storedName);
    if (!this.isInsideRoot(physicalPath)) {
      throw new PpidHttpError(500, "Path upload tidak aman");
    }

    try {
      await writeFile(physicalPath, upload.content, { flag: "wx" });
    } catch {
      await unlink(physicalPath).catch(() => undefined);
      throw new PpidHttpError(500, "Gagal menyimpan berkas");
    }

    return {
      storagePath: `${relativeDirectory}/${storedName}`,
      physicalPath,
    };
  }

  resolveStoredFile(storagePath: string): string {
    if (!storagePath || isAbsolute(storagePath) || storagePath.split(/[\\/]/).includes("..")) {
      throw new PpidHttpError(404, "Berkas tidak ditemukan");
    }
    const target = resolve(this.root, storagePath);
    if (!this.isInsideRoot(target)) {
      throw new PpidHttpError(404, "Berkas tidak ditemukan");
    }
    return target;
  }

  async openStoredFile(storagePath: string): Promise<string> {
    const target = this.resolveStoredFile(storagePath);
    try {
      const info = await stat(target);
      if (!info.isFile()) throw new Error("not a file");
    } catch {
      throw new PpidHttpError(404, "Berkas tidak ditemukan");
    }
    return target;
  }

  async removeFiles(paths: readonly string[]): Promise<void> {
    await Promise.all(paths.map((path) => unlink(path).catch(() => undefined)));
  }

  sendFile(response: Response, physicalPath: string, originalName: string, mimeType: string): void {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Type", mimeType);
    response.download(physicalPath, originalName, () => {
      // Errors after the headers are sent cannot be converted into a JSON
      // response. The file is checked before this helper is called.
    });
  }

  private isInsideRoot(target: string): boolean {
    const rel = relative(this.root, target);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
  }
}
