import { createHash } from "node:crypto";
import type { SkillPackageFile } from "./types";

export function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function rootChecksum(files: Pick<SkillPackageFile, "path" | "checksum" | "byteSize">[]) {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => Buffer.from(a.path).compare(Buffer.from(b.path)))) {
    hash.update(file.path, "utf8");
    hash.update("\0");
    hash.update(file.checksum, "ascii");
    hash.update("\0");
    hash.update(String(file.byteSize), "ascii");
    hash.update("\n");
  }
  return hash.digest("hex");
}
