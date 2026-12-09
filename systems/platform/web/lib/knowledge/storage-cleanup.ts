import { createAdminSupabase } from "@/lib/supabase/admin";
import { knowledgeStoragePath, loadKnowledgeSpaceById } from "./context";
import { sourceIdSchema } from "./schema";

const bucket = "knowledge-files";

type StorageEntry = { name: string; id: string | null };
export type StoragePort = {
  list(
    path: string,
    options: { limit: number; offset: number },
  ): Promise<{ data: StorageEntry[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ error: { message: string } | null }>;
};

async function listSourceStorageObjects(storage: StoragePort, prefix: string): Promise<string[]> {
  const paths: string[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await storage.list(prefix, { limit: 1000, offset });
    if (error) throw new Error(error.message);
    const entries = data ?? [];
    for (const entry of entries) {
      const path = `${prefix}/${entry.name}`;
      if (entry.id === null) paths.push(...(await listSourceStorageObjects(storage, path)));
      else paths.push(path);
    }
    if (entries.length === 0) return paths;
    offset += entries.length;
  }
}

/** Removes files below a source prefix, retaining the supplied active path and
 * any immutable artifact referenced by knowledge_indexed_documents. */
export async function cleanupSourceStorageObjects(input: {
  prefix: string;
  currentStoragePath?: string;
  preservedPaths?: string[];
  storage: StoragePort;
}): Promise<void> {
  const normalizedPrefix = input.prefix.replace(/\/+$/, "");
  if (input.currentStoragePath && !input.currentStoragePath.startsWith(`${normalizedPrefix}/`)) {
    throw new Error("Path file aktif berada di luar sumber.");
  }
  const preserved = new Set([
    ...(input.currentStoragePath ? [input.currentStoragePath] : []),
    ...(input.preservedPaths ?? []),
  ]);
  const obsoletePaths = (await listSourceStorageObjects(input.storage, normalizedPrefix)).filter(
    (path) => !preserved.has(path),
  );
  for (let start = 0; start < obsoletePaths.length; start += 1000) {
    const { error } = await input.storage.remove(obsoletePaths.slice(start, start + 1000));
    if (error) throw new Error(error.message);
  }
}

/** Called after isolated indexing to remove superseded file objects while
 * preserving the source's current storage path and every immutable artifact
 * referenced by knowledge_indexed_documents (needed for Unpublish/Publish). */
export async function cleanupSupersededSourceFiles(input: {
  sourceId: string;
  activatedRevisionId: string;
}): Promise<void> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.activatedRevisionId);
  const supabase = createAdminSupabase();
  const { data: source, error } = await supabase
    .from("knowledge_sources")
    .select("storage_path,kind,knowledge_space_id")
    .eq("id", input.sourceId)
    .maybeSingle();
  if (
    error ||
    !source ||
    source.kind !== "file" ||
    !source.storage_path ||
    !source.knowledge_space_id
  ) {
    throw new Error("Snapshot sumber belum aktif.");
  }
  const spaceId = source.knowledge_space_id;
  const space = await loadKnowledgeSpaceById(supabase, spaceId);
  if (!space) throw new Error("Snapshot sumber belum aktif.");
  const { data: indexedRows, error: indexedError } = await supabase
    .from("knowledge_indexed_documents")
    .select("artifact_storage_key")
    .eq("source_id", input.sourceId)
    .eq("knowledge_space_id", spaceId)
    .not("artifact_storage_key", "is", null);
  if (indexedError) throw new Error("Artefak terindeks tidak dapat dimuat.");
  const { data: revisionRows, error: revisionError } = await supabase
    .from("knowledge_source_revisions")
    .select("content_storage_path")
    .eq("source_id", input.sourceId)
    .eq("knowledge_space_id", spaceId)
    .not("content_storage_path", "is", null);
  if (revisionError) throw new Error("Snapshot revision tidak dapat dimuat.");
  const prefix = knowledgeStoragePath(space, input.sourceId, "");
  await cleanupSourceStorageObjects({
    prefix: prefix.replace(/\/+$/, ""),
    currentStoragePath: source.storage_path,
    preservedPaths: [
      ...indexedRows.map((row) => row.artifact_storage_key),
      ...revisionRows.map((row) => row.content_storage_path),
    ].filter((path): path is string => Boolean(path)),
    storage: supabase.storage.from(bucket),
  });
}
