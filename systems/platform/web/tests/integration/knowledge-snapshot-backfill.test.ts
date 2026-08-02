import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, integrationEnabled, stubServerEnv } from "./helpers/supabase";
import {
  createKnowledgeSnapshotBackfillPorts,
  runKnowledgeSnapshotBackfill,
  type BackfillMode,
  type KnowledgeSnapshotBackfillPorts,
} from "@/lib/knowledge/snapshots";
import { normalizeKnowledgeMarkdown } from "@/lib/knowledge/schema";

const suite = integrationEnabled ? describe : describe.skip;

const parseClientCalls = vi.hoisted(() => vi.fn());
const lightragClientCalls = vi.hoisted(() => vi.fn());
const fetchCalls = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {
  throw new Error("backfill must never fetch a URL");
}));

vi.mock("@/lib/knowledge/parse-client", () => ({
  LightRagParseClient: class {
    constructor(...args: unknown[]) {
      parseClientCalls(...args);
    }
  },
}));
vi.mock("@/lib/lightrag/client", () => ({
  LightRagClient: class {
    constructor(...args: unknown[]) {
      lightragClientCalls(...args);
    }
  },
}));
vi.mock("@/lib/knowledge/url-policy", () => ({
  fetchPublicDocument: (...args: unknown[]) => fetchCalls(args),
}));

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

type BackfillFixture = {
  db: ReturnType<typeof adminClient>;
  adminId: string;
  institutionId: string;
  fileSourceId: string;
  fileRevisionId: string;
  textSourceId: string;
  webSourceId: string;
  urlStoredSourceId: string;
  urlUnavailableSourceId: string;
  textMarkdown: string;
  cleanup: () => Promise<void>;
};

async function createBackfillFixture(): Promise<BackfillFixture> {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `backfill-${suffix}@example.invalid`;
  const { data: user, error: userError } = await db.auth.admin.createUser({
    email,
    password: "Only-for-confirmed-development-42!",
    email_confirm: true,
  });
  if (userError) throw userError;
  const adminId = user.user.id;
  await db.from("profiles").upsert({ id: adminId, email });
  const { data: institution, error: institutionError } = await db
    .from("institutions")
    .insert({ name: `Backfill ${suffix}`, slug: `backfill-${suffix}`, created_by: adminId })
    .select("id")
    .single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });

  const fileSourceId = crypto.randomUUID();
  const fileRevisionId = crypto.randomUUID();
  const textSourceId = crypto.randomUUID();
  const webSourceId = crypto.randomUUID();
  const webRevisionId = crypto.randomUUID();
  const urlStoredSourceId = crypto.randomUUID();
  const urlStoredRevisionId = crypto.randomUUID();
  const urlUnavailableSourceId = crypto.randomUUID();
  const urlUnavailableRevisionId = crypto.randomUUID();

  const fileMarkdown = "# File terurai\n";
  const webMarkdown = "# Halaman web\n";
  const urlMarkdown = "# URL tersimpan\n";
  const textContent = "Teks baris 1\r\nTeks baris 2";
  const textMarkdown = normalizeKnowledgeMarkdown(textContent);

  const filePath = `${institutionId}/${fileSourceId}/final-${sha256(fileMarkdown)}.md`;
  const webKey = `${institutionId}/${webSourceId}/normalized.md`;
  const urlPath = `${institutionId}/${urlStoredSourceId}/revisions/${urlStoredRevisionId}/${sha256(urlMarkdown)}.md`;

  const upload = async (bucket: string, path: string, content: string) => {
    const { error } = await db.storage
      .from(bucket)
      .upload(path, new Blob([content], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    if (error) throw error;
  };
  await upload("knowledge-files", filePath, fileMarkdown);
  await upload("web-scrape-files", webKey, webMarkdown);
  await upload("knowledge-files", urlPath, urlMarkdown);

  await db.from("knowledge_sources").insert([
    {
      id: fileSourceId,
      institution_id: institutionId,
      kind: "file",
      title: "File Sumber",
      storage_path: "original/raw.pdf",
      mime_type: "application/pdf",
      status: "awaiting_review",
      created_by: adminId,
    },
    {
      id: textSourceId,
      institution_id: institutionId,
      kind: "text",
      title: "Teks Sumber",
      content_text: textContent,
      status: "ready",
      created_by: adminId,
    },
    {
      id: webSourceId,
      institution_id: institutionId,
      kind: "web",
      title: "Web Sumber",
      source_url: "https://example.go.id/halaman",
      status: "ready",
      created_by: adminId,
    },
    {
      id: urlStoredSourceId,
      institution_id: institutionId,
      kind: "url",
      title: "URL Tersimpan",
      source_url: "https://example.go.id/url",
      status: "ready",
      created_by: adminId,
    },
    {
      id: urlUnavailableSourceId,
      institution_id: institutionId,
      kind: "url",
      title: "URL Kosong",
      source_url: "https://example.go.id/kosong",
      status: "pending",
      created_by: adminId,
    },
  ]);

  await db.from("knowledge_source_revisions").insert([
    {
      id: fileRevisionId,
      institution_id: institutionId,
      source_id: fileSourceId,
      revision_number: 1,
      status: "pending",
      serving_state: "not_serving",
    },
    {
      id: webRevisionId,
      institution_id: institutionId,
      source_id: webSourceId,
      revision_number: 1,
      status: "ready",
      serving_state: "serving",
      activated_at: new Date().toISOString(),
    },
    {
      id: urlStoredRevisionId,
      institution_id: institutionId,
      source_id: urlStoredSourceId,
      revision_number: 1,
      status: "ready",
      serving_state: "serving",
      title_snapshot: "URL Tersimpan",
      content_storage_bucket: "knowledge-files",
      content_storage_path: urlPath,
      content_checksum: sha256(urlMarkdown),
      activated_at: new Date().toISOString(),
    },
    {
      id: urlUnavailableRevisionId,
      institution_id: institutionId,
      source_id: urlUnavailableSourceId,
      revision_number: 1,
      status: "pending",
      serving_state: "not_serving",
    },
  ]);

  await db.from("knowledge_parse_drafts").insert({
    id: crypto.randomUUID(),
    institution_id: institutionId,
    source_id: fileSourceId,
    revision_id: fileRevisionId,
    review_status: "approved",
    original_checksum: "0".repeat(64),
    final_markdown_path: filePath,
    final_markdown_checksum: sha256(fileMarkdown),
    version: 1,
    approved_by: adminId,
    approved_at: new Date().toISOString(),
  });

  const configId = crypto.randomUUID();
  await db.from("web_scrape_configs").insert({
    id: configId,
    institution_id: institutionId,
    target_agent_id: "00000000-0000-4000-8000-000000000001",
    name: `Scrape ${suffix}`,
    operation: "scrape",
    seed_urls: ["https://example.go.id/halaman"],
    allowed_domains: ["example.go.id"],
    max_document_bytes: 20_971_520,
    timezone: "Asia/Jakarta",
    created_by: adminId,
    updated_by: adminId,
  });
  const runId = crypto.randomUUID();
  await db.from("web_scrape_runs").insert({
    id: runId,
    institution_id: institutionId,
    config_id: configId,
    config_version: 1,
    config_snapshot: {},
    operation: "scrape",
    trigger: "manual",
    trigger_actor_id: adminId,
  });
  const webItemId = crypto.randomUUID();
  await db.from("web_scrape_items").insert({
    id: webItemId,
    institution_id: institutionId,
    config_id: configId,
    canonical_url: "https://example.go.id/halaman",
    knowledge_source_id: webSourceId,
  });
  await db.from("web_scrape_item_revisions").insert({
    id: crypto.randomUUID(),
    institution_id: institutionId,
    item_id: webItemId,
    run_id: runId,
    canonical_url: "https://example.go.id/halaman",
    final_url: "https://example.go.id/halaman",
    media_type: "text/markdown",
    byte_size: Buffer.byteLength(webMarkdown),
    raw_checksum: hex64(),
    normalized_checksum: sha256(webMarkdown),
    original_storage_key: `${institutionId}/${webSourceId}/original.md`,
    normalized_storage_key: webKey,
    candidate_workspace_key: hex64(),
    candidate_document_key: hex64(),
    pipeline_hash: hex64(),
    state: "kept",
    promoted_revision_id: webRevisionId,
    reviewed_by: adminId,
    reviewed_at: new Date().toISOString(),
  });

  await db.from("knowledge_sources")
    .update({ active_revision_id: webRevisionId, latest_revision_id: webRevisionId })
    .eq("id", webSourceId)
    .eq("institution_id", institutionId);
  await db.from("knowledge_sources")
    .update({ active_revision_id: urlStoredRevisionId, latest_revision_id: urlStoredRevisionId })
    .eq("id", urlStoredSourceId)
    .eq("institution_id", institutionId);

  return {
    db,
    adminId,
    institutionId,
    fileSourceId,
    fileRevisionId,
    textSourceId,
    webSourceId,
    urlStoredSourceId,
    urlUnavailableSourceId,
    textMarkdown,
    cleanup: async () => {
      await db.from("web_scrape_item_revisions").delete().eq("institution_id", institutionId);
      await db.from("web_scrape_items").delete().eq("institution_id", institutionId);
      await db.from("web_scrape_runs").delete().eq("institution_id", institutionId);
      await db.from("web_scrape_configs").delete().eq("institution_id", institutionId);
      await db.from("knowledge_sources").delete().eq("institution_id", institutionId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

async function countCompleteSnapshots(institutionId: string): Promise<number> {
  const { count, error } = await adminClient()
    .from("knowledge_source_revisions")
    .select("id", { count: "exact", head: true })
    .eq("institution_id", institutionId)
    .not("title_snapshot", "is", null)
    .not("content_storage_path", "is", null);
  if (error) throw error;
  return count ?? 0;
}

async function countPendingIndexJobs(institutionId: string): Promise<number> {
  const { count, error } = await adminClient()
    .from("knowledge_jobs")
    .select("id", { count: "exact", head: true })
    .eq("institution_id", institutionId)
    .eq("operation", "index_revision")
    .eq("status", "pending");
  if (error) throw error;
  return count ?? 0;
}

async function readActivePointers(institutionId: string): Promise<Record<string, string | null>> {
  const { data, error } = await adminClient()
    .from("knowledge_sources")
    .select("id, active_revision_id")
    .eq("institution_id", institutionId);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((source) => [source.id, source.active_revision_id]));
}

suite("knowledge snapshot backfill", () => {
  let cleanup: (() => Promise<void>) | undefined;
  let records: Array<{ institutionId: string; sourceId: string; revisionId: string | null; code: string }> = [];

  beforeAll(async () => {
    stubServerEnv();
    const db = adminClient();
    const { error } = await db.storage.createBucket("web-scrape-files", {
      public: false,
      fileSizeLimit: 100 * 1024 * 1024,
    });
    if (error && !String(error.message).toLowerCase().includes("already exists")) throw error;
  });

  afterEach(async () => {
    await cleanup?.();
  });

  function runBackfill(mode: BackfillMode, institutionId: string): ReturnType<typeof runKnowledgeSnapshotBackfill> {
    records = [];
    const ports: KnowledgeSnapshotBackfillPorts = {
      ...createKnowledgeSnapshotBackfillPorts(adminClient()),
      record: async (input) => {
        records.push(input);
      },
    };
    return runKnowledgeSnapshotBackfill({ mode, institutionId, batchSize: 100 }, ports);
  }

  it("inventories stored results, applies them idempotently, and verifies without reprocessing", async () => {
    const fixture = await createBackfillFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { institutionId } = fixture;

    const activePointersBefore = await readActivePointers(institutionId);

    const inventory = await runBackfill("inventory", institutionId);
    expect(inventory).toMatchObject({ total: 5, stored: 4, contentUnavailable: 1 });

    const applied = await runBackfill("apply", institutionId);
    expect(applied.failed).toBe(0);
    expect(await countCompleteSnapshots(institutionId)).toBe(4);
    expect(await countPendingIndexJobs(institutionId)).toBe(0);

    const replayed = await runBackfill("apply", institutionId);
    expect(replayed.createdObjects).toBe(0);
    expect(replayed.conflicts).toBe(0);
    expect(await readActivePointers(institutionId)).toEqual(activePointersBefore);

    const { data: textSource, error: textSourceError } = await db
      .from("knowledge_sources")
      .select("latest_revision_id")
      .eq("id", fixture.textSourceId)
      .eq("institution_id", institutionId)
      .single();
    expect(textSourceError).toBeNull();
    expect(textSource?.latest_revision_id).toBeTruthy();
    const textRevisionPath = `${institutionId}/${fixture.textSourceId}/revisions/${textSource!.latest_revision_id}/${sha256(fixture.textMarkdown)}.md`;
    const { data: storedText, error: storedTextError } = await db.storage
      .from("knowledge-files")
      .download(textRevisionPath);
    expect(storedTextError).toBeNull();
    expect(await storedText!.text()).toBe(fixture.textMarkdown);

    const fileDestPath = `${institutionId}/${fixture.fileSourceId}/revisions/${fixture.fileRevisionId}/${sha256("# File terurai\n")}.md`;
    const { data: storedFile, error: storedFileError } = await db.storage
      .from("knowledge-files")
      .download(fileDestPath);
    expect(storedFileError).toBeNull();
    expect(await storedFile!.text()).toBe("# File terurai\n");
    await db.storage.from("knowledge-files").update(
      fileDestPath,
      new Blob(["# Rusak\n"], { type: "text/markdown" }),
      { upsert: true },
    );

    const verified = await runBackfill("verify", institutionId);
    expect(verified.conflicts + verified.failed).toBeGreaterThan(0);
    const mismatch = records.find((record) => record.code === "SNAPSHOT_CHECKSUM_MISMATCH");
    expect(mismatch).toBeDefined();
    expect(mismatch).toMatchObject({
      sourceId: fixture.fileSourceId,
      revisionId: fixture.fileRevisionId,
    });
    expect(Object.keys(mismatch as Record<string, unknown>).sort()).toEqual([
      "code",
      "institutionId",
      "revisionId",
      "sourceId",
    ]);

    expect(parseClientCalls).not.toHaveBeenCalled();
    expect(lightragClientCalls).not.toHaveBeenCalled();
    expect(fetchCalls).not.toHaveBeenCalled();
  });
});
