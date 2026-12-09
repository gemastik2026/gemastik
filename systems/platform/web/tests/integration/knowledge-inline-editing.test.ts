import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, rpcCall, stubServerEnv } from "./helpers/supabase";
import { authorizeInstitutionAdmin, type AuthorizedInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeSourceDetail, getKnowledgeProcessingSnapshot } from "@/lib/knowledge/detail";
import { saveKnowledgeSourceRevision } from "@/lib/knowledge/editing";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { KNOWLEDGE_SNAPSHOT_BUCKET } from "@/lib/knowledge/snapshots";
const suite = integrationEnabled ? describe : describe.skip;

beforeAll(() => {
  stubServerEnv();
});

function contextForActor(
  actor: Parameters<typeof authorizeInstitutionAdmin>[0],
  fixture: Pick<Fixture, "institutionSlug"> & { institutionId: string },
) {
  const membership = authorizeInstitutionAdmin(actor, fixture.institutionSlug);
  return createWorkspaceKnowledgeContext(
    {
      actor,
      membership,
    } satisfies AuthorizedInstitutionAdmin,
    fixture.institutionSlug,
  );
}

type Fixture = {
  db: ReturnType<typeof adminClient>;
  adminId: string;
  institutionId: string;
  institutionSlug: string;
  spaceId: string;
  sourceId: string;
  latestRevisionId: string;
  activeRevisionId: string;
  jobId: string;
  markdown: string;
  path: string;
  checksum: string;
  context: ReturnType<typeof createWorkspaceKnowledgeContext>;
  cleanup: () => Promise<void>;
};

async function createEditableFixture(): Promise<Fixture> {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `edit-${suffix}@example.invalid`;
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
    .insert({ name: `Editable ${suffix}`, slug: `editable-${suffix}`, created_by: adminId })
    .select("id")
    .single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  const institutionSlug = `editable-${suffix}`;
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
  const spaceId = space.id;

  const sourceId = crypto.randomUUID();
  const latestRevisionId = crypto.randomUUID();
  const activeRevisionId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const markdown = "# Snapshot terbaru\n";
  const checksum = createHash("sha256").update(markdown).digest("hex");
  const path = `${institutionId}/${sourceId}/revisions/${latestRevisionId}/${checksum}.md`;

  const upload = await db.storage
    .from(KNOWLEDGE_SNAPSHOT_BUCKET)
    .upload(path, new Blob([markdown], { type: "text/markdown" }), {
      contentType: "text/markdown",
      upsert: false,
    });
  if (upload.error) throw upload.error;

  await db.from("knowledge_sources").insert({
    id: sourceId,
    knowledge_space_id: spaceId,
    kind: "text",
    title: "Judul terbaru",
    content_text: "Konten sumber asli",
    status: "indexing",
    edit_version: 3,
    is_active: true,
    created_by: adminId,
  });
  await db.from("knowledge_source_revisions").insert([
    {
      id: latestRevisionId,
      knowledge_space_id: spaceId,
      source_id: sourceId,
      revision_number: 3,
      status: "processing",
      title_snapshot: "Judul terbaru",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: path,
      content_checksum: checksum,
      serving_state: "not_serving",
    },
    {
      id: activeRevisionId,
      knowledge_space_id: spaceId,
      source_id: sourceId,
      revision_number: 2,
      status: "ready",
      serving_state: "serving",
      activated_at: new Date().toISOString(),
    },
  ]);
  await db.from("knowledge_jobs").insert({
    id: jobId,
    knowledge_space_id: spaceId,
    source_id: sourceId,
    revision_id: latestRevisionId,
    operation: "index_revision",
    status: "processing",
    progress: 60,
    max_attempts: 3,
  });
  await db
    .from("knowledge_sources")
    .update({ latest_revision_id: latestRevisionId, active_revision_id: activeRevisionId })
    .eq("id", sourceId)
    .eq("knowledge_space_id", spaceId);

  return {
    db,
    adminId,
    institutionId,
    institutionSlug,
    spaceId,
    sourceId,
    latestRevisionId,
    activeRevisionId,
    jobId,
    markdown,
    path,
    checksum,
    context: createWorkspaceKnowledgeContext(
      {
        actor: {
          id: adminId,
          email,
          displayName: email,
          globalRole: null,
          disabled: false,
          memberships: [
            {
              institutionId,
              institutionSlug,
              institutionName: `Editable ${suffix}`,
              institutionLogoUrl: "",
              institutionStatus: "active",
              membershipStatus: "active",
              role: "institution_admin",
            },
          ],
        },
        membership: {
          institutionId,
          institutionSlug,
          institutionName: `Editable ${suffix}`,
          institutionLogoUrl: "",
          institutionStatus: "active",
          membershipStatus: "active",
          role: "institution_admin",
        },
      },
      institutionSlug,
    ),
    cleanup: async () => {
      await db
        .from("knowledge_sources")
        .delete()
        .eq("id", sourceId)
        .eq("knowledge_space_id", spaceId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

suite("knowledge inline editing services", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("returns the complete verified detail for an authorized admin", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;

    const detail = await getKnowledgeSourceDetail({
      context: fixture.context,
      sourceId: fixture.sourceId,
    });

    expect(detail).toMatchObject({
      id: fixture.sourceId,
      title: "Judul terbaru",
      contentState: "available",
      markdown: "# Snapshot terbaru\n",
      editVersion: 3,
      latestRevisionId: fixture.latestRevisionId,
      activeRevisionId: fixture.activeRevisionId,
      latestJob: { id: fixture.jobId, status: "processing", progress: 60, error: null },
    });
  });

  it("keeps the polling snapshot free of editor content", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;

    const status = await getKnowledgeProcessingSnapshot({
      context: fixture.context,
      sourceId: fixture.sourceId,
    });

    expect(Object.keys(status)).not.toContain("markdown");
    expect(Object.keys(status)).not.toContain("contentState");
    expect(status.latestRevision).toMatchObject({
      id: fixture.latestRevisionId,
      status: "processing",
    });
    expect(status.activeRevision).toMatchObject({ id: fixture.activeRevisionId, status: "ready" });
  });

  it("rejects cross-tenant access even for another institution admin", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const other = await createEditableFixture();

    await expect(
      getKnowledgeSourceDetail({
        context: other.context,
        sourceId: fixture.sourceId,
      }),
    ).rejects.toThrow();
    await other.cleanup();
  });

  it("rejects a non-member actor even when authenticated", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { data: outsider, error } = await db.auth.admin.createUser({
      email: `outsider-${crypto.randomUUID()}@example.invalid`,
      password: "Only-for-confirmed-development-42!",
      email_confirm: true,
    });
    if (error) throw error;

    expect(() =>
      contextForActor(
        {
          id: outsider.user.id,
          email: outsider.user.email ?? "",
          displayName: outsider.user.email ?? "Outsider",
          globalRole: null,
          disabled: false,
          memberships: [],
        },
        fixture,
      ),
    ).toThrow();
    await db.auth.admin.deleteUser(outsider.user.id);
  });

  it("rejects a disabled admin actor", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    await db
      .from("profiles")
      .update({ disabled_at: new Date().toISOString() })
      .eq("id", fixture.adminId);

    expect(() =>
      contextForActor(
        {
          id: fixture.adminId,
          email: "disabled@example.invalid",
          displayName: "Disabled",
          globalRole: null,
          disabled: true,
          memberships: [
            {
              institutionId: fixture.institutionId,
              institutionSlug: fixture.institutionSlug,
              institutionName: "",
              institutionLogoUrl: "",
              institutionStatus: "active",
              membershipStatus: "active",
              role: "institution_admin",
            },
          ],
        },
        fixture,
      ),
    ).toThrow();
  });

  it("reports content_unavailable when the snapshot object is missing", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const { db, sourceId } = fixture;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).remove([fixture.path]);

    const detail = await getKnowledgeSourceDetail({
      context: fixture.context,
      sourceId,
    });

    expect(detail.contentState).toBe("content_unavailable");
    expect(detail.markdown).toBeNull();
  });

  it("reports content_unavailable when the downloaded checksum mismatches", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const { db, sourceId } = fixture;
    await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .update(fixture.path, new Blob(["# Isi B\n"], { type: "text/markdown" }), { upsert: true });

    const detail = await getKnowledgeSourceDetail({
      context: fixture.context,
      sourceId,
    });

    expect(detail.contentState).toBe("content_unavailable");
    expect(detail.markdown).toBeNull();
  });

  it("reports content_unavailable for a legacy row without a stored result", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const { db, sourceId, latestRevisionId, activeRevisionId } = fixture;
    await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).remove([fixture.path]);
    await db
      .from("knowledge_source_revisions")
      .update({
        title_snapshot: null,
        content_storage_bucket: null,
        content_storage_path: null,
        content_checksum: null,
      })
      .eq("id", latestRevisionId)
      .eq("knowledge_space_id", fixture.spaceId);

    const detail = await getKnowledgeSourceDetail({
      context: fixture.context,
      sourceId,
    });

    expect(detail.contentState).toBe("content_unavailable");
    expect(detail.markdown).toBeNull();
    expect(detail.activeRevisionId).toBe(activeRevisionId);
  });

  it("saves a revision end-to-end and returns a conflict-safe result on stale version", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;

    const result = await saveKnowledgeSourceRevision({
      context: fixture.context,
      sourceId: fixture.sourceId,
      expectedEditVersion: 3,
      title: "Judul suntingan",
      markdown: "# Isi suntingan\n",
    });

    expect(result).toMatchObject({ status: "indexing", editVersion: 4 });
    if (!("error" in result)) {
      const snapshotPath = `${fixture.institutionId}/${fixture.sourceId}/revisions/${result.revisionId}/${createHash("sha256").update("# Isi suntingan\n").digest("hex")}.md`;
      const { data: stored, error: storedError } = await fixture.db.storage
        .from(KNOWLEDGE_SNAPSHOT_BUCKET)
        .download(snapshotPath);
      expect(storedError).toBeNull();
      expect(await stored!.text()).toBe("# Isi suntingan\n");
    }

    const conflict = await saveKnowledgeSourceRevision({
      context: fixture.context,
      sourceId: fixture.sourceId,
      expectedEditVersion: 3,
      title: "Kedaluwarsa",
      markdown: "# Kedaluwarsa\n",
    });
    expect(conflict).toMatchObject({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 4,
      },
    });

    const detail = await getKnowledgeSourceDetail({
      context: fixture.context,
      sourceId: fixture.sourceId,
    });
    expect(detail.title).toBe("Judul suntingan");
    expect(detail.editVersion).toBe(4);
  });
});

suite("knowledge snapshot ingestion enforcement contract", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("dropped the four legacy snapshot-ingestion functions", async () => {
    const db = adminClient();
    const calls = [
      {
        name: "create_knowledge_revision",
        args: {
          actor_id: crypto.randomUUID(),
          target_institution_id: crypto.randomUUID(),
          source_id: crypto.randomUUID(),
        },
      },
      {
        name: "reindex_knowledge_source",
        args: {
          actor_id: crypto.randomUUID(),
          target_institution_id: crypto.randomUUID(),
          source_id: crypto.randomUUID(),
        },
      },
      {
        name: "retry_knowledge_source",
        args: {
          actor_id: crypto.randomUUID(),
          target_institution_id: crypto.randomUUID(),
          source_id: crypto.randomUUID(),
        },
      },
      {
        name: "retry_knowledge_index",
        args: { p_institution_id: crypto.randomUUID(), p_source_id: crypto.randomUUID() },
      },
    ];
    for (const call of calls) {
      const { error } = await rpcCall(db, call.name, call.args);
      expect(error?.code, `${call.name} must not resolve through PostgREST`).toBe("PGRST202");
    }
  });

  it("every creation/approval/promotion path leaves a complete payload", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { adminId, institutionId } = fixture;

    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const markdown = "# Teks lengkap\n";
    const checksum = createHash("sha256").update(markdown).digest("hex");
    const path = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    const uploaded = await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(path, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    expect(uploaded.error).toBeNull();

    const { data, error } = await db.rpc("create_knowledge_text_source_with_snapshot", {
      p_actor_id: adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_source_id: sourceId,
      p_revision_id: revisionId,
      p_title: "Teks lengkap",
      p_original_text: markdown,
      p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_path: path,
      p_checksum: checksum,
    });
    expect(error).toBeNull();

    const { data: revisions, error: revisionsError } = await db
      .from("knowledge_source_revisions")
      .select(
        "title_snapshot,content_storage_bucket,content_storage_path,content_checksum,revision_number",
      )
      .eq("knowledge_space_id", fixture.spaceId)
      .eq("source_id", sourceId)
      .order("revision_number", { ascending: true });
    expect(revisionsError).toBeNull();
    for (const revision of revisions ?? []) {
      expect(revision.title_snapshot).toBeTruthy();
      expect(revision.content_storage_bucket).toBe(KNOWLEDGE_SNAPSHOT_BUCKET);
      expect(revision.content_storage_path).toBeTruthy();
      expect(revision.content_checksum).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(data?.[0]).toMatchObject({ source_id: sourceId, revision_id: revisionId });
  });

  it("blocks incomplete payload writes through the table constraint", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { sourceId } = fixture;

    const { error } = await db.from("knowledge_source_revisions").insert({
      knowledge_space_id: fixture.spaceId,
      source_id: sourceId,
      revision_number: 99,
      status: "pending",
      title_snapshot: "Judul tanpa konten",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: null,
      content_checksum: null,
    });
    expect(error?.code).toBe("23514");
  });

  it("file-draft approval leaves a complete snapshot payload", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { adminId, institutionId, institutionSlug } = fixture;

    const originalPath = `${institutionId}/fixture/approve.md`;
    const original = await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(originalPath, new Blob(["# Konten asli\n"], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    expect(original.error).toBeNull();

    const { data: draftData, error: draftError } = await rpcCall(
      db,
      "create_knowledge_file_draft",
      {
        p_actor_id: adminId,
        p_portal: "workspace",
        p_context_institution_id: institutionId,
        p_context_institution_slug: institutionSlug,
        p_batch_id: null,
        p_created_by: adminId,
        p_title: "Draft approval",
        p_mime: "text/markdown",
        p_size: 15,
        p_checksum: createHash("sha256").update("# Konten asli\n").digest("hex"),
        p_path: originalPath,
        p_kind: "file",
      },
    );
    expect(draftError).toBeNull();
    const draft = (draftData as Array<Record<string, unknown>> | null)?.[0] as unknown as {
      source_id: string;
      draft_id: string;
      job_id: string;
    };
    if (!draft?.source_id || !draft.draft_id || !draft.job_id)
      throw new Error("file draft not created");

    const parse = await rpcCall(db, "complete_knowledge_parse", {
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
    expect(parse.error).toBeNull();

    const markdown = "# Hasil disetujui\n";
    const checksum = createHash("sha256").update(markdown).digest("hex");
    const revisionId = crypto.randomUUID();
    const revisionPath = `${institutionId}/${draft.source_id}/revisions/${revisionId}/${checksum}.md`;
    const uploaded = await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(revisionPath, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    expect(uploaded.error).toBeNull();

    const { data: approved, error: approveError } = await rpcCall(
      db,
      "approve_knowledge_parse_draft",
      {
        p_actor_id: adminId,
        p_portal: "workspace",
        p_context_institution_id: institutionId,
        p_context_institution_slug: institutionSlug,
        p_source_id: draft.source_id,
        p_draft_id: draft.draft_id,
        p_expected_version: 1,
        p_revision_id: revisionId,
        p_title: "Hasil disetujui",
        p_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
        p_path: revisionPath,
        p_checksum: checksum,
      },
    );
    expect(approveError).toBeNull();
    expect((approved as Array<Record<string, unknown>> | null)?.[0]).toMatchObject({
      revision_id: revisionId,
    });

    const { data: revision, error: revisionError } = await db
      .from("knowledge_source_revisions")
      .select("title_snapshot,content_storage_bucket,content_storage_path,content_checksum")
      .eq("id", revisionId)
      .eq("knowledge_space_id", fixture.spaceId)
      .single();
    expect(revisionError).toBeNull();
    expect(revision).toMatchObject({
      title_snapshot: "Hasil disetujui",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: revisionPath,
      content_checksum: checksum,
    });
    expect(revision?.content_checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("web promotion preserves the candidate Space", async () => {
    const fixture = await createEditableFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { adminId, institutionId, institutionSlug, spaceId } = fixture;

    const canonicalUrl = `https://web.example.go.id/${crypto.randomUUID()}`;
    const { data: jobId, error: jobError } = await db.rpc("create_web_scrape_job", {
      p_actor_id: adminId,
      p_portal: "workspace",
      p_context_institution_id: institutionId,
      p_context_institution_slug: institutionSlug,
      p_payload: {
        operation: "scrape",
        sourceUrl: canonicalUrl,
        options: { onlyMainContent: true },
      },
      p_key: crypto.randomUUID(),
      p_checksum: "a".repeat(64),
    });
    expect(jobError).toBeNull();
    if (!jobId) throw new Error("web scrape job not created");

    const { data: run } = await db
      .from("web_scrape_runs")
      .select("id")
      .eq("job_id", jobId)
      .single();
    if (!run) throw new Error("web scrape run not created");

    const markdown = "# Berita web\n\nIsi web.\n";
    const checksum = createHash("sha256").update(markdown).digest("hex");
    const { data: item, error: itemError } = await db
      .from("web_scrape_items")
      .insert({
        knowledge_space_id: spaceId,
        canonical_url: canonicalUrl,
      })
      .select("id")
      .single();
    expect(itemError).toBeNull();
    if (!item) throw new Error("web scrape item not created");

    const { data: candidate, error: candidateError } = await db
      .from("web_scrape_item_revisions")
      .insert({
        knowledge_space_id: spaceId,
        item_id: item.id,
        run_id: run.id,
        attempt_id: run.id,
        job_id: jobId,
        canonical_url: canonicalUrl,
        final_url: canonicalUrl,
        media_type: "text/markdown",
        byte_size: markdown.length,
        raw_checksum: createHash("sha256").update("raw").digest("hex"),
        normalized_checksum: checksum,
        original_storage_key: `${institutionId}/candidates/${crypto.randomUUID()}/original.md`,
        normalized_storage_key: `${institutionId}/candidates/${crypto.randomUUID()}/normalized.md`,
        candidate_workspace_key: createHash("sha256").update("workspace").digest("hex"),
        candidate_document_key: createHash("sha256").update("document").digest("hex"),
        result_kind: "content",
        state: "needs_review",
      })
      .select("id")
      .single();
    expect(candidateError).toBeNull();
    if (!candidate) throw new Error("web scrape candidate not created");

    const { data: sourceId, error: resolveError } = await db.rpc(
      "find_or_create_web_scrape_source",
      {
        p_actor_id: adminId,
        p_portal: "workspace",
        p_context_institution_id: institutionId,
        p_context_institution_slug: institutionSlug,
        p_candidate_revision_id: candidate.id,
      },
    );
    expect(resolveError).toBeNull();
    const sourceIdNonNull = sourceId as string;

    const revisionId = crypto.randomUUID();
    const revisionPath = `${institutionId}/${sourceIdNonNull}/revisions/${revisionId}/${checksum}.md`;
    const uploaded = await db.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(revisionPath, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    expect(uploaded.error).toBeNull();

    const { data: prepared, error: prepareError } = await db.rpc("prepare_web_scrape_promotion", {
      p_actor_id: adminId,
      p_portal: "workspace",
      p_context_institution_id: institutionId,
      p_context_institution_slug: institutionSlug,
      p_candidate_revision_id: candidate.id,
      p_worker_id: "integration-worker",
      p_revision_id: revisionId,
      p_title_snapshot: "Berita web",
      p_content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      p_content_storage_path: revisionPath,
      p_content_checksum: checksum,
      p_lease_seconds: 90,
    });
    expect(prepareError).toBeNull();
    expect(prepared?.[0]).toMatchObject({ source_id: sourceIdNonNull, revision_id: revisionId });

    const { data: revision, error: revisionError } = await db
      .from("knowledge_source_revisions")
      .select(
        "title_snapshot,content_storage_bucket,content_storage_path,content_checksum,knowledge_space_id",
      )
      .eq("id", revisionId)
      .eq("knowledge_space_id", spaceId)
      .single();
    expect(revisionError).toBeNull();
    expect(revision).toMatchObject({
      title_snapshot: "Berita web",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: revisionPath,
      content_checksum: checksum,
      knowledge_space_id: spaceId,
    });
    expect(revision?.content_checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});
