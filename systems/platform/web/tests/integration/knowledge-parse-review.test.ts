import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { KNOWLEDGE_SNAPSHOT_BUCKET } from "@/lib/knowledge/snapshots";

const suite = integrationEnabled ? describe : describe.skip;

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function createFixture() {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `parse-review-${suffix}@example.invalid`;
  const password = "Only-for-confirmed-development-42!";
  const { data: created, error: userError } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (userError) throw userError;
  const adminId = created.user.id;
  await db.from("profiles").upsert({ id: adminId, email });
  const { data: institution, error: institutionError } = await db.from("institutions").insert({
    name: `Parse Review ${suffix}`,
    slug: `parse-review-${suffix}`,
    created_by: adminId,
  }).select("id").single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });
  return {
    db,
    adminId,
    institutionId,
    cleanup: async () => {
      await db.from("knowledge_sources").delete().eq("institution_id", institutionId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

suite("Knowledge snapshot-complete ingestion", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("creates file parse drafts and jobs without incomplete Knowledge revisions", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const originalPath = `${institutionId}/fixture/original.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      originalPath,
      new Blob(["# Konten asli\n"], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );

    const { data: draftData, error: draftError } = await db.rpc("create_knowledge_file_draft", {
      p_institution_id: institutionId,
      p_batch_id: null,
      p_created_by: adminId,
      p_title: "Draft file",
      p_mime_type: "text/markdown",
      p_byte_size: 15,
      p_content_checksum: sha256("# Konten asli\n"),
      p_storage_path: originalPath,
      p_source_kind: "file",
    } as never);
    expect(draftError).toBeNull();
    const draft = draftData?.[0] as { source_id: string; revision_id: string | null; draft_id: string; job_id: string };
    expect(draft).toBeDefined();
    expect(draft.revision_id).toBeNull();

    const { data: revisions, error: revisionsError } = await db
      .from("knowledge_source_revisions")
      .select("id")
      .eq("source_id", draft.source_id)
      .eq("institution_id", institutionId);
    expect(revisionsError).toBeNull();
    expect(revisions).toHaveLength(0);

    const { data: job, error: jobError } = await db
      .from("knowledge_jobs")
      .select("revision_id,operation,status")
      .eq("id", draft.job_id)
      .eq("institution_id", institutionId)
      .single();
    expect(jobError).toBeNull();
    expect(job).toMatchObject({ operation: "parse_document", status: "pending" });
    expect(job?.revision_id).toBeNull();
  });

  it("creates no Knowledge revision on a reparse before approval", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const originalPath = `${institutionId}/fixture/reparse.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      originalPath,
      new Blob(["# Konten reparse\n"], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );
    const { data: draftData } = await db.rpc("create_knowledge_file_draft", {
      p_institution_id: institutionId,
      p_batch_id: null,
      p_created_by: adminId,
      p_title: "Draft reparse",
      p_mime_type: "text/markdown",
      p_byte_size: 16,
      p_content_checksum: sha256("# Konten reparse\n"),
      p_storage_path: originalPath,
      p_source_kind: "file",
    } as never);
    const draft = draftData?.[0] as { source_id: string };

    const { data: reparseData, error: reparseError } = await db.rpc("reparse_knowledge_source", {
      p_institution_id: institutionId,
      p_source_id: draft.source_id,
      p_content_checksum: sha256("# Konten reparse\n"),
    });
    expect(reparseError).toBeNull();
    expect(reparseData?.[0]).toBeDefined();

    const { data: revisions } = await db
      .from("knowledge_source_revisions")
      .select("id")
      .eq("source_id", draft.source_id)
      .eq("institution_id", institutionId);
    expect(revisions).toHaveLength(0);
  });

  it("approves a file draft into a complete snapshot revision and stays idempotent", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const originalPath = `${institutionId}/fixture/approve.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      originalPath,
      new Blob(["# Konten asli\n"], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );
    const { data: draftData } = await db.rpc("create_knowledge_file_draft", {
      p_institution_id: institutionId,
      p_batch_id: null,
      p_created_by: adminId,
      p_title: "Draft approval",
      p_mime_type: "text/markdown",
      p_byte_size: 15,
      p_content_checksum: sha256("# Konten asli\n"),
      p_storage_path: originalPath,
      p_source_kind: "file",
    } as never);
    const draft = draftData?.[0] as { source_id: string; draft_id: string; job_id: string };

    await db.rpc("complete_knowledge_parse", {
      p_job_id: draft.job_id,
      p_draft_id: draft.draft_id,
      p_parser_version: "parser-1",
      p_pipeline_version: "pipeline-1",
      p_parser_markdown_path: `${institutionId}/${draft.source_id}/drafts/${draft.draft_id}/parser-markdown.md`,
      p_derivative_path: "",
      p_parse_metadata: { canonicalMediaType: "text/markdown" },
      p_parse_statistics: { pages: 1 },
      p_warnings: [],
    });

    const approvedMarkdown = "# Hasil disetujui\n";
    const checksum = sha256(approvedMarkdown);
    const revisionId = crypto.randomUUID();
    const revisionPath = `${institutionId}/${draft.source_id}/revisions/${revisionId}/${checksum}.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      revisionPath,
      new Blob([approvedMarkdown], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );

    const approveArgs = {
      actor_id: adminId,
      target_institution_id: institutionId,
      p_source_id: draft.source_id,
      p_draft_id: draft.draft_id,
      expected_version: 1,
      p_revision_id: revisionId,
      p_title_snapshot: "Hasil disetujui",
      p_content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_content_storage_path: revisionPath,
      p_content_checksum: checksum,
    };
    const { data: approved, error: approveError } = await db.rpc("approve_knowledge_parse_draft", approveArgs);
    expect(approveError).toBeNull();
    const approval = approved?.[0] as { revision_id: string; edit_version: number; job_id: string; status: string };
    expect(approval).toMatchObject({ revision_id: revisionId, edit_version: 1, status: "indexing" });

    const { data: revision, error: revisionError } = await db
      .from("knowledge_source_revisions")
      .select("id,title_snapshot,content_storage_bucket,content_storage_path,content_checksum,revision_number")
      .eq("id", revisionId)
      .eq("institution_id", institutionId)
      .single();
    expect(revisionError).toBeNull();
    expect(revision).toMatchObject({
      title_snapshot: "Hasil disetujui",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: revisionPath,
      content_checksum: checksum,
      revision_number: 1,
    });

    const { data: source } = await db
      .from("knowledge_sources")
      .select("latest_revision_id,title,edit_version,status")
      .eq("id", draft.source_id)
      .eq("institution_id", institutionId)
      .single();
    expect(source).toMatchObject({
      latest_revision_id: revisionId,
      title: "Hasil disetujui",
      edit_version: 1,
      status: "indexing",
    });

    const { data: replay, error: replayError } = await db.rpc("approve_knowledge_parse_draft", approveArgs);
    expect(replayError).toBeNull();
    expect(replay?.[0]).toMatchObject({ revision_id: revisionId, job_id: approval.job_id });
  });

  it("creates a snapshot-complete text source", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const text = "Konten teks\n";
    const checksum = sha256(text);
    const path = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      path,
      new Blob([text], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );

    const { data, error } = await db.rpc("create_knowledge_text_source_with_snapshot", {
      actor_id: adminId,
      target_institution_id: institutionId,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      title_snapshot: "Sumber teks",
      original_text: text,
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: path,
      content_checksum: checksum,
    });
    expect(error).toBeNull();
    expect(data?.[0]).toMatchObject({ source_id: sourceId, revision_id: revisionId });

    const { data: revision } = await db
      .from("knowledge_source_revisions")
      .select("content_storage_bucket,content_checksum,content_storage_path,title_snapshot")
      .eq("id", revisionId)
      .eq("institution_id", institutionId)
      .single();
    expect(revision).toMatchObject({
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_checksum: checksum,
      content_storage_path: path,
      title_snapshot: "Sumber teks",
    });
    const { data: source } = await db
      .from("knowledge_sources")
      .select("latest_revision_id,edit_version,status,kind,content_text")
      .eq("id", sourceId)
      .eq("institution_id", institutionId)
      .single();
    expect(source).toMatchObject({
      latest_revision_id: revisionId,
      edit_version: 1,
      status: "indexing",
      kind: "text",
      content_text: text,
    });
  });

  it("creates a snapshot-complete URL source", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const markdown = "# Berita\n\nIsi berita utama.\n";
    const checksum = sha256(markdown);
    const path = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      path,
      new Blob([markdown], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );

    const { data, error } = await db.rpc("create_knowledge_url_source_with_snapshot", {
      actor_id: adminId,
      target_institution_id: institutionId,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      title_snapshot: "Berita",
      source_url: "https://example.go.id/berita",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: path,
      content_checksum: checksum,
    });
    expect(error).toBeNull();
    expect(data?.[0]).toMatchObject({ source_id: sourceId, revision_id: revisionId });

    const { data: source } = await db
      .from("knowledge_sources")
      .select("latest_revision_id,edit_version,status,kind,source_url")
      .eq("id", sourceId)
      .eq("institution_id", institutionId)
      .single();
    expect(source).toMatchObject({
      latest_revision_id: revisionId,
      edit_version: 1,
      status: "indexing",
      kind: "url",
      source_url: "https://example.go.id/berita",
    });
    const { data: revision } = await db
      .from("knowledge_source_revisions")
      .select("content_storage_bucket,content_checksum")
      .eq("id", revisionId)
      .eq("institution_id", institutionId)
      .single();
    expect(revision).toMatchObject({
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_checksum: checksum,
    });
  });

  it("rejects a cross-tenant snapshot path for a new text source", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, adminId, institutionId } = fixture;

    const otherInstitutionId = "99999999-9999-4999-8999-999999999999";
    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const checksum = sha256("Konten teks\n");
    const path = `${otherInstitutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;

    const { error } = await db.rpc("create_knowledge_text_source_with_snapshot", {
      actor_id: adminId,
      target_institution_id: institutionId,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      title_snapshot: "Sumber teks",
      original_text: "Konten teks\n",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: path,
      content_checksum: checksum,
    });
    expect(error).not.toBeNull();
  });
});
