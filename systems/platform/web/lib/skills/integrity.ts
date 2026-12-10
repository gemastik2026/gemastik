import "server-only";

import { sha256 } from "./checksum";
import type { SkillWorkingFile } from "./types";

/**
 * Working files created or edited in the Studio can carry a stale checksum
 * (or none at all, e.g. a file added from the file tree). The API derives the
 * stored bytes from `text`; this keeps the accompanying metadata honest and
 * satisfies the commit schema before the request leaves the server.
 */
export function withComputedIntegrity<
  T extends Pick<SkillWorkingFile, "isText" | "text" | "byteSize" | "checksum">,
>(files: T[]): T[] {
  return files.map((file) => {
    if (!file.isText || file.text === null) return file;
    const bytes = new TextEncoder().encode(file.text);
    return {
      ...file,
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
    };
  });
}
