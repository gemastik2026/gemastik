import {
  CREATOR_PROTOCOL_VERSION,
  creatorScopeSchema,
  type CreatorScope,
} from "@/lib/skill-creator/contracts";
import {
  creatorSessionInfoSchema,
  creatorWorkspacePatchOperationSchema,
  type CreatorSessionInfo,
  type CreatorWorkspacePatchOperation,
  type CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SESSIONS_ENDPOINT = "/api/skill-creator/sessions";

export class CreatorWorkspaceClientError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message = code,
  ) {
    super(message);
    this.name = "CreatorWorkspaceClientError";
  }
}

type FetchOptions = {
  fetchImpl?: typeof fetch;
};

function scopeQuery(scope: CreatorScope): string {
  return encodeURIComponent(JSON.stringify(creatorScopeSchema.parse(scope)));
}

async function responseError(response: Response): Promise<CreatorWorkspaceClientError> {
  let code = response.status >= 500 ? "CREATOR_SERVER_ERROR" : "CREATOR_REQUEST_FAILED";
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.length > 0) code = body.error;
  } catch {
    // Preserve the status-based fallback for an empty or malformed error body.
  }
  return new CreatorWorkspaceClientError(code, response.status, `Creator workspace request failed (${response.status}).`);
}

export function decodeStrictBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error("non-canonical base64");
  }
  const binary = atob(value);
  let canonical = "";
  for (let offset = 0; offset < binary.length; offset += 0x8000) {
    canonical += String.fromCharCode(...binary.slice(offset, offset + 0x8000).split("").map((character) => character.charCodeAt(0)));
  }
  if (btoa(canonical) !== value) throw new Error("non-canonical base64");
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function parseSessionInfo(response: Response): Promise<CreatorSessionInfo> {
  if (!response.ok) throw await responseError(response);
  const parsed = creatorSessionInfoSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new CreatorWorkspaceClientError("CREATOR_SESSION_RESPONSE_INVALID", response.status, "Creator session response was invalid.");
  }
  if (!await verifyCreatorWorkspaceSnapshot(parsed.data.snapshot)) {
    throw new CreatorWorkspaceClientError("CREATOR_SNAPSHOT_INVALID", response.status, "Creator session snapshot was invalid.");
  }
  return parsed.data;
}

export async function createCreatorSession(input: {
  scope: CreatorScope;
  agentId: string;
  skillId: string | null;
  baselineRevisionId: string | null;
  initialSnapshot: CreatorWorkspaceSnapshot | null;
} & FetchOptions): Promise<CreatorSessionInfo> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(SESSIONS_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      version: CREATOR_PROTOCOL_VERSION,
      scope: input.scope,
      target: {
        agentId: input.agentId,
        skillId: input.skillId,
        baselineRevisionId: input.baselineRevisionId,
      },
      initialSnapshot: input.initialSnapshot,
    }),
  });
  return parseSessionInfo(response);
}

export async function getCreatorSession(input: {
  sessionId: string;
  scope: CreatorScope;
} & FetchOptions): Promise<CreatorSessionInfo> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(`${SESSIONS_ENDPOINT}/${encodeURIComponent(input.sessionId)}?scope=${scopeQuery(input.scope)}`, {
    method: "GET",
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  return parseSessionInfo(response);
}

export async function patchCreatorSession(input: {
  sessionId: string;
  scope: CreatorScope;
  expectedWorkspaceVersion: number;
  operations: CreatorWorkspacePatchOperation[];
} & FetchOptions): Promise<CreatorSessionInfo> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const operations = input.operations.map((operation) => creatorWorkspacePatchOperationSchema.parse(operation));
  const response = await fetchImpl(`${SESSIONS_ENDPOINT}/${encodeURIComponent(input.sessionId)}/files`, {
    method: "PATCH",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      version: CREATOR_PROTOCOL_VERSION,
      scope: input.scope,
      expectedWorkspaceVersion: input.expectedWorkspaceVersion,
      operations,
    }),
  });
  return parseSessionInfo(response);
}

export async function stopCreatorSession(input: {
  sessionId: string;
  scope: CreatorScope;
  keepalive?: boolean;
} & FetchOptions): Promise<void> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(`${SESSIONS_ENDPOINT}/${encodeURIComponent(input.sessionId)}/stop?scope=${scopeQuery(input.scope)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    keepalive: input.keepalive === true,
  });
  if (!response.ok) throw await responseError(response);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    value += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(value);
}

const bytesFromBase64 = decodeStrictBase64;

export async function verifyCreatorWorkspaceSnapshot(snapshot: CreatorWorkspaceSnapshot): Promise<boolean> {
  try {
    for (const file of snapshot.files) {
      const bytes = file.isText
        ? file.text === null ? null : new TextEncoder().encode(file.text)
        : file.contentBase64 === null ? null : decodeStrictBase64(file.contentBase64);
      if (bytes === null || bytes.byteLength !== file.byteSize || await sha256Hex(bytes) !== file.checksum) return false;
    }
    const computed = await rootChecksum(snapshot.files);
    return computed === snapshot.rootChecksum;
  } catch {
    return false;
  }
}

function comparePaths(a: string, b: string): number {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  const shared = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < shared; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.byteLength - right.byteLength;
}

export async function workspaceSnapshotFromFiles(
  files: SkillWorkingFile[],
  workspaceVersion = 1,
  acceptedSnapshot: CreatorWorkspaceSnapshot | null = null,
): Promise<CreatorWorkspaceSnapshot> {
  const snapshotFiles: CreatorWorkspaceSnapshot["files"] = [];
  for (const file of files) {
    if (!file.isText) {
      const acceptedFile = acceptedSnapshot?.files.find((candidate) =>
        !candidate.isText
        && candidate.contentBase64 !== null
        && (candidate.id === file.id || candidate.path === file.path)
        && candidate.checksum === file.checksum
        && candidate.byteSize === file.byteSize,
      );
      if (acceptedFile === undefined) {
        throw new CreatorWorkspaceClientError("CREATOR_BINARY_CONTENT_UNAVAILABLE", 0, "Binary draft content is not available in the browser.");
      }
      snapshotFiles.push({
        id: file.id,
        path: file.path,
        mimeType: file.mimeType,
        byteSize: acceptedFile.byteSize,
        checksum: acceptedFile.checksum,
        isText: false,
        text: null,
        contentBase64: acceptedFile.contentBase64,
      });
      continue;
    }
    if (file.text === null) {
      throw new CreatorWorkspaceClientError("CREATOR_BINARY_CONTENT_UNAVAILABLE", 0, "Binary draft content is not available in the browser.");
    }
    const bytes = new TextEncoder().encode(file.text);
    snapshotFiles.push({
      id: file.id,
      path: file.path,
      mimeType: file.mimeType,
      byteSize: bytes.byteLength,
      checksum: await sha256Hex(bytes),
      isText: true,
      text: file.text,
      contentBase64: null,
    });
  }
  snapshotFiles.sort((a, b) => comparePaths(a.path, b.path));
  return {
    workspaceVersion,
    files: snapshotFiles,
    rootChecksum: await rootChecksum(snapshotFiles),
  };
}

export function workingFilesFromSnapshot(
  snapshot: CreatorWorkspaceSnapshot,
  sessionId: string,
): SkillWorkingFile[] {
  return snapshot.files.map((file) => {
    const text = file.isText ? file.text : null;
    if (!file.isText && file.contentBase64 !== null) bytesFromBase64(file.contentBase64);
    return {
      id: file.id,
      path: file.path,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      checksum: file.checksum,
      isText: file.isText,
      text,
      stagedFileToken: null,
      origin: { kind: "workspace" as const, sessionId, checksum: file.checksum },
    };
  });
}

async function rootChecksum(files: Array<Pick<CreatorWorkspaceSnapshot["files"][number], "path" | "checksum" | "byteSize">>): Promise<string> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const file of [...files].sort((a, b) => comparePaths(a.path, b.path))) {
    parts.push(encoder.encode(`${file.path}\0${file.checksum}\0${file.byteSize}\n`));
  }
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return sha256Hex(bytes);
}

async function operationContent(file: SkillWorkingFile): Promise<{ mimeType: string; text: string | null; contentBase64: string | null }> {
  if (file.isText && file.text !== null) {
    return { mimeType: file.mimeType, text: file.text, contentBase64: null };
  }
  throw new CreatorWorkspaceClientError("CREATOR_BINARY_CONTENT_UNAVAILABLE", 0, "Binary draft content is not available in the browser.");
}

export async function diffCreatorFiles(
  previous: SkillWorkingFile[],
  next: SkillWorkingFile[],
): Promise<CreatorWorkspacePatchOperation[]> {
  const before = new Map(previous.map((file) => [file.path, file]));
  const after = new Map(next.map((file) => [file.path, file]));
  const operations: CreatorWorkspacePatchOperation[] = [];

  for (const file of previous) {
    if (!after.has(file.path)) operations.push({ kind: "delete", path: file.path, beforeChecksum: file.checksum });
  }
  for (const file of next) {
    const prior = before.get(file.path);
    if (!prior) {
      const content = await operationContent(file);
      operations.push({ kind: "create", path: file.path, ...content });
    } else if (prior.text !== file.text || prior.mimeType !== file.mimeType || prior.isText !== file.isText) {
      const content = await operationContent(file);
      operations.push({ kind: "update", path: file.path, beforeChecksum: prior.checksum, ...content });
    }
  }
  return operations;
}
