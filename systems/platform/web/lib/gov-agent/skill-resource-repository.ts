import "server-only";

import { sha256 } from "@/lib/skills/checksum";

export type SkillResourceLocation = {
  skillId: string;
  revisionId: string;
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
  storageKey: string;
};

export type SkillResourceReadInput = {
  skillId: string;
  revisionId: string;
  path: string;
  offset: number;
  limit: number;
};

export type SkillResourceReadResult =
  | {
      kind: "text";
      path: string;
      mimeType: string;
      offset: number;
      nextOffset: number;
      end: boolean;
      text: string;
    }
  | {
      kind: "image";
      path: string;
      mimeType: "image/jpeg" | "image/png" | "image/webp";
      dataUrl: string;
    }
  | {
      kind: "metadata";
      path: string;
      mimeType: string;
      byteSize: number;
      reason: "unsupported_binary";
    };

export class SkillResourceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SkillResourceError";
  }
}

type ReaderDeps = {
  locations: readonly SkillResourceLocation[];
  isActive: (skillId: string, revisionId: string) => boolean;
  downloadObject: (storageKey: string) => Promise<Uint8Array>;
};

const MAX_TEXT_SLICE = 32_768;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

function normalizeResourcePath(path: string): string {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.includes("\0") ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[a-zA-Z]:[\\/]/.test(path)
  ) {
    throw new SkillResourceError("SKILL_RESOURCE_PATH", "Path resource tidak valid.");
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new SkillResourceError("SKILL_RESOURCE_PATH", "Path resource tidak valid.");
  }
  return segments.join("/").normalize("NFC");
}

function boundedInteger(value: number, fallback: number, maximum: number): number {
  if (!Number.isInteger(value) || value < 0) return fallback;
  return Math.min(value, maximum);
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type SkillResourceReader = (
  input: SkillResourceReadInput,
) => Promise<SkillResourceReadResult>;

export function createSkillResourceReader(deps: ReaderDeps): SkillResourceReader {
  const locationByIdentity = new Map(
    deps.locations.map((location) => [
      `${location.skillId}:${location.revisionId}:${location.path.normalize("NFC")}`,
      location,
    ]),
  );

  return async (input) => {
    const path = normalizeResourcePath(input.path);
    if (!deps.isActive(input.skillId, input.revisionId)) {
      throw new SkillResourceError("SKILL_RESOURCE_DENIED", "Resource Skill belum diaktifkan.");
    }
    const location = locationByIdentity.get(`${input.skillId}:${input.revisionId}:${path}`);
    if (!location) {
      throw new SkillResourceError("SKILL_RESOURCE_NOT_FOUND", "Resource Skill tidak ditemukan.");
    }

    const bytes = await deps.downloadObject(location.storageKey);
    if (bytes.byteLength !== location.byteSize || sha256(bytes) !== location.checksum) {
      throw new SkillResourceError(
        "SKILL_RESOURCE_CHECKSUM",
        "Checksum resource Skill tidak cocok.",
      );
    }

    const imageMime = location.mimeType as "image/jpeg" | "image/png" | "image/webp";
    if (!location.isText && IMAGE_MIMES.has(location.mimeType)) {
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        return {
          kind: "metadata",
          path,
          mimeType: location.mimeType,
          byteSize: bytes.byteLength,
          reason: "unsupported_binary",
        };
      }
      return {
        kind: "image",
        path,
        mimeType: imageMime,
        dataUrl: `data:${location.mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
      };
    }
    if (!location.isText) {
      return {
        kind: "metadata",
        path,
        mimeType: location.mimeType,
        byteSize: bytes.byteLength,
        reason: "unsupported_binary",
      };
    }

    const text = decodeUtf8(bytes);
    if (text === null) {
      return {
        kind: "metadata",
        path,
        mimeType: location.mimeType,
        byteSize: bytes.byteLength,
        reason: "unsupported_binary",
      };
    }
    const offset = boundedInteger(input.offset, 0, text.length);
    const requestedLimit = boundedInteger(input.limit, MAX_TEXT_SLICE, MAX_TEXT_SLICE);
    const slice = text.slice(offset, offset + Math.max(1, requestedLimit));
    const nextOffset = offset + slice.length;
    return {
      kind: "text",
      path,
      mimeType: location.mimeType,
      offset,
      nextOffset,
      end: nextOffset >= text.length,
      text: slice,
    };
  };
}
