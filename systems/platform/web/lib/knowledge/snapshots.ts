import "server-only";
import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { knowledgeOwnerPrefix, type KnowledgeSpace } from "./context";
import {
  knowledgeMarkdownBytes,
  MAX_KNOWLEDGE_MARKDOWN_BYTES,
  normalizeKnowledgeMarkdown,
  sourceIdSchema,
} from "./schema";

export const KNOWLEDGE_SNAPSHOT_BUCKET = "knowledge-files";

function snapshotError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export type KnowledgeSnapshot = {
  revisionId: string;
  bucket: typeof KNOWLEDGE_SNAPSHOT_BUCKET;
  path: string;
  checksum: string;
  bytes: Uint8Array;
};

/** Validates an owner-derived snapshot path. The first segment is the storage
 * owner prefix: "platform" or the institution UUID. There is no global prefix. */
function assertKnowledgeSnapshotPath(path: string): void {
  const segments = path.split("/");
  const [prefix, sourceId, resource, revisionId, filename] = segments;
  const ownerPrefixValid = prefix === "platform" || sourceIdSchema.safeParse(prefix).success;
  if (
    segments.length !== 5 ||
    !ownerPrefixValid ||
    resource !== "revisions" ||
    !sourceIdSchema.safeParse(sourceId).success ||
    !sourceIdSchema.safeParse(revisionId).success ||
    !/^[0-9a-f]{64}\.md$/.test(filename)
  ) {
    throw snapshotError("SNAPSHOT_PATH_INVALID");
  }
}

export function knowledgeRevisionSnapshotPath(input: {
  space: KnowledgeSpace;
  sourceId: string;
  revisionId: string;
  checksum: string;
}): string {
  const sourceId = sourceIdSchema.parse(input.sourceId);
  const revisionId = sourceIdSchema.parse(input.revisionId);
  if (!/^[0-9a-f]{64}$/.test(input.checksum)) throw snapshotError("SNAPSHOT_CHECKSUM_INVALID");
  return [
    knowledgeOwnerPrefix(input.space),
    sourceId,
    "revisions",
    revisionId,
    input.checksum + ".md",
  ].join("/");
}

export function createKnowledgeSnapshot(input: {
  space: KnowledgeSpace;
  sourceId: string;
  revisionId: string;
  markdown: string;
}): KnowledgeSnapshot {
  const bytes = knowledgeMarkdownBytes(input.markdown);
  if (bytes.byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) {
    throw snapshotError("SNAPSHOT_TOO_LARGE");
  }
  const checksum = createHash("sha256").update(bytes).digest("hex");
  return {
    revisionId: input.revisionId,
    bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
    path: knowledgeRevisionSnapshotPath({
      space: input.space,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
      checksum,
    }),
    checksum,
    bytes,
  };
}

export type DownloadVerifiedSnapshotInput = {
  bucket: string;
  path: string;
  expectedChecksum: string;
  sourceId?: string;
};

export async function downloadVerifiedKnowledgeSnapshot(
  input: DownloadVerifiedSnapshotInput,
): Promise<string> {
  if (input.bucket !== KNOWLEDGE_SNAPSHOT_BUCKET) {
    throw snapshotError("SNAPSHOT_BUCKET_INVALID");
  }
  assertKnowledgeSnapshotPath(input.path);
  if (input.sourceId) {
    const sourceId = sourceIdSchema.parse(input.sourceId);
    if (input.path.split("/")[1] !== sourceId) {
      throw snapshotError("SNAPSHOT_PATH_INVALID");
    }
  }
  if (!/^[0-9a-f]{64}$/.test(input.expectedChecksum)) {
    throw snapshotError("SNAPSHOT_CHECKSUM_INVALID");
  }

  const supabase = createAdminSupabase();
  const { data, error } = await supabase.storage.from(input.bucket).download(input.path);
  if (error) throw snapshotError("SNAPSHOT_DOWNLOAD_FAILED");

  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) {
    throw snapshotError("SNAPSHOT_TOO_LARGE");
  }
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== input.expectedChecksum) {
    throw snapshotError("SNAPSHOT_CHECKSUM_MISMATCH");
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw snapshotError("SNAPSHOT_UTF8_INVALID");
  }
  return normalizeKnowledgeMarkdown(text);
}
