import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, rpcCall } from "./helpers/supabase";
import { KNOWLEDGE_SNAPSHOT_BUCKET } from "@/lib/knowledge/snapshots";

const suite = integrationEnabled ? describe : describe.skip;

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
  const { data: institution, error: institutionError } = await db
    .from("institutions")
    .insert({
      name: `Parse Review ${suffix}`,
      slug: `parse-review-${suffix}`,
      created_by: adminId,
    })
    .select("id")
    .single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  const institutionSlug = `parse-review-${suffix}`;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });
  const { data: space, error: spaceError } = await db
    .from("knowledge_spaces")
    .insert({
      owner_scope: "institution",
      institution_id: institutionId,
    })
    .select("id")
    .single();
  if (spaceError) throw spaceError;
  return {
    db,
    adminId,
    institutionId,
    institutionSlug,
    spaceId: space.id,
    cleanup: async () => {
      await db.from("knowledge_sources").delete().eq("knowledge_space_id", space.id);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

function fileDraftArgs(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  title: string,
  checksum: string,
  path: string,
) {
  return {
    p_actor_id: fixture.adminId,
    p_portal: "workspace",
    p_context_institution_id: fixture.institutionId,
    p_context_institution_slug: fixture.institutionSlug,
    p_batch_id: null,
    p_created_by: fixture.adminId,
    p_title: title,
    p_mime: "text/markdown",
    p_size: 15,
    p_checksum: checksum,
    p_path: path,
    p_kind: "file",
  } as never;
}

suite("Knowledge snapshot-complete ingestion", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("creates file parse drafts and jobs without incomplete Knowledge revisions", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, institutionId, spaceId } = fixture;

    const originalPath = `${institutionId}/fixture/original.md`;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(originalPath, new Blob(["# Konten asli\n"], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });

    const { data: draftData, error: draftError } = await db.rpc(
      "create_knowledge_file_draft",
      fileDraftArgs(fixture, "Draft file", sha256("# Konten asli\n"), originalPath),
    );
    expect(draftError).toBeNull();
    const draft = draftData?.[0] as {
      source_id: string;
      revision_id: string | null;
      draft_id: string;
      job_id: string;
    };
    expect(draft).toBeDefined();
    expect(draft.revision_id).toBeNull();

    const { data: revisions, error: revisionsError } = await db
      .from("knowledge_source_revisions")
      .select("id")
      .eq("source_id", draft.source_id)
      .eq("knowledge_space_id", spaceId);
    expect(revisionsError).toBeNull();
    expect(revisions).toHaveLength(0);

    const { data: job, error: jobError } = await db
      .from("knowledge_jobs")
      .select("revision_id,operation,status")
      .eq("id", draft.job_id)
      .eq("knowledge_space_id", spaceId)
      .single();
    expect(jobError).toBeNull();
    expect(job).toMatchObject({ operation: "parse_document", status: "pending" });
    expect(job?.revision_id).toBeNull();
  });

  it("creates no Knowledge revision on a reparse before approval", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, institutionId, spaceId } = fixture;

    const originalPath = `${institutionId}/fixture/reparse.md`;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(originalPath, new Blob(["# Konten reparse\n"], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    const { data: draftData } = await db.rpc(
      "create_knowledge_file_draft",
      fileDraftArgs(fixture, "Draft reparse", sha256("# Konten reparse\n"), originalPath),
    );
    const draft = draftData?.[0] as { source_id: string };

    const { data: reparseData, error: reparseError } = await rpcCall(
      db,
      "reparse_knowledge_source",
      {
        p_actor_id: fixture.adminId,
        p_portal: "workspace",
        p_context_institution_id: fixture.institutionId,
        p_context_institution_slug: fixture.institutionSlug,
        p_source_id: draft.source_id,
        p_checksum: sha256("# Konten reparse\n"),
      },
    );
    expect(reparseError).toBeNull();
    expect((reparseData as Array<Record<string, unknown>> | null)?.[0]).toBeDefined();

    const { data: revisions } = await db
      .from("knowledge_source_revisions")
      .select("id")
      .eq("source_id", draft.source_id)
      .eq("knowledge_space_id", spaceId);
    expect(revisions).toHaveLength(0);
  });

  it("approves a file draft into a complete snapshot revision and stays idempotent", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, institutionId, institutionSlug } = fixture;

    const originalPath = `${institutionId}/fixture/approve.md`;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(originalPath, new Blob(["# Konten asli\n"], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    const { data: draftData } = await db.rpc(
      "create_knowledge_file_draft",
      fileDraftArgs(fixture, "Draft approval", sha256("# Konten asli\n"), originalPath),
    );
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
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(revisionPath, new Blob([approvedMarkdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });

    const approveArgs = {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: institutionSlug,
      p_source_id: draft.source_id,
      p_draft_id: draft.draft_id,
      p_expected_version: 1,
      p_revision_id: revisionId,
      p_title: "Hasil disetujui",
      p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_path: revisionPath,
      p_checksum: checksum,
    };
    const { data: approved, error: approveError } = await rpcCall(
      db,
      "approve_knowledge_parse_draft",
      approveArgs,
    );
    expect(approveError).toBeNull();
    const approval = (approved as Array<Record<string, unknown>> | null)?.[0] as unknown as {
      revision_id: string;
      edit_version: number;
      job_id: string;
      status: string;
    };
    expect(approval).toMatchObject({
      revision_id: revisionId,
      edit_version: 1,
      status: "indexing",
    });

    const { data: revision, error: revisionError } = await db
      .from("knowledge_source_revisions")
      .select(
        "id,title_snapshot,content_storage_bucket,content_storage_path,content_checksum,revision_number",
      )
      .eq("id", revisionId)
      .eq("knowledge_space_id", fixture.spaceId)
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
      .eq("knowledge_space_id", fixture.spaceId)
      .single();
    expect(source).toMatchObject({
      latest_revision_id: revisionId,
      title: "Hasil disetujui",
      edit_version: 1,
      status: "indexing",
    });

    const { data: replay, error: replayError } = await rpcCall(
      db,
      "approve_knowledge_parse_draft",
      approveArgs,
    );
    expect(replayError).toBeNull();
    expect((replay as Array<Record<string, unknown>> | null)?.[0]).toMatchObject({
      revision_id: revisionId,
      job_id: approval.job_id,
    });
  });

  it("creates a snapshot-complete text source", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, institutionId, institutionSlug } = fixture;

    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const text = "Konten teks\n";
    const checksum = sha256(text);
    const path = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(path, new Blob([text], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });

    const { data, error } = await db.rpc("create_knowledge_text_source_with_snapshot", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: institutionSlug,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: "Sumber teks",
      p_original_text: text,
      p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_path: path,
      p_checksum: checksum,
    });
    expect(error).toBeNull();
    expect(data?.[0]).toMatchObject({ source_id: sourceId, revision_id: revisionId });

    const { data: revision } = await db
      .from("knowledge_source_revisions")
      .select("content_storage_bucket,content_checksum,content_storage_path,title_snapshot")
      .eq("id", revisionId)
      .eq("knowledge_space_id", fixture.spaceId)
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
      .eq("knowledge_space_id", fixture.spaceId)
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
    const { db, institutionId, institutionSlug } = fixture;

    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const markdown = "# Berita\n\nIsi berita utama.\n";
    const checksum = sha256(markdown);
    const path = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(path, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });

    const { data, error } = await db.rpc("create_knowledge_url_source_with_snapshot", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: institutionSlug,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: "Berita",
      p_source_url: "https://example.go.id/berita",
      p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_path: path,
      p_checksum: checksum,
    });
    expect(error).toBeNull();
    expect(data?.[0]).toMatchObject({ source_id: sourceId, revision_id: revisionId });

    const { data: source } = await db
      .from("knowledge_sources")
      .select("latest_revision_id,edit_version,status,kind,source_url")
      .eq("id", sourceId)
      .eq("knowledge_space_id", fixture.spaceId)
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
      .eq("knowledge_space_id", fixture.spaceId)
      .single();
    expect(revision).toMatchObject({
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_checksum: checksum,
    });
  });

  it("rejects a cross-owner snapshot path for a new text source", async () => {
    const fixture = await createFixture();
    cleanup = fixture.cleanup;
    const { db, institutionSlug } = fixture;

    const otherInstitutionId = "99999999-9999-4999-8999-999999999999";
    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const checksum = sha256("Konten teks\n");
    const path = `${otherInstitutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;

    const { error } = await db.rpc("create_knowledge_text_source_with_snapshot", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: institutionSlug,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: "Sumber teks",
      p_original_text: "Konten teks\n",
      p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_path: path,
      p_checksum: checksum,
    });
    expect(error).not.toBeNull();
  });
});
