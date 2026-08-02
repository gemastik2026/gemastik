# Knowledge Inline Editing and Immutable Source Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn each Knowledge detail page into an explicit-save Markdown editor whose immutable revisions obey optimistic concurrency and latest-wins LightRAG activation without interrupting the currently serving revision.

**Architecture:** Supabase keeps separate admin-visible `latest_revision_id` and Gov-Agent-serving `active_revision_id` pointers, while private Storage holds checksum-addressed Markdown snapshots. A server-only save service uploads a snapshot before an atomic RPC advances the latest pointer and supersedes older work; the worker indexes only that snapshot, guards eligibility before and after LightRAG work, and performs an atomic guarded cutover. A reducer-backed React editor preserves concurrent local typing, polls only processing metadata, and reuses one safe Markdown renderer with the parser-review workspace.

**Tech Stack:** Node.js 22, npm 10, Next.js 16 App Router, React 19, TypeScript 6, Supabase/PostgreSQL 17, private Supabase Storage, `@supabase/supabase-js` 2.110.7, Zod 4.4.3, `react-markdown` 10.1.0, `remark-gfm` 4.0.1, `sanitize-html` 2.17.6, Vitest 4, Testing Library, Playwright 1.61, and pgTAP.

## Global Constraints

- Editable fields are exactly the Knowledge title and canonical Markdown; source URL, kind, MIME type, byte size, timestamps, and revision identifiers remain read-only.
- The integrated editor is required for stored `file`, `text`, and `web` results. A legacy `url` item may expose stored Markdown when one exists, but implementation must never fetch it merely to make an old item editable.
- Original files, original URLs, parser artifacts, and every successful revision snapshot are immutable. Uploading or acquiring a new source always creates a new Knowledge item.
- Existing-item controls named `Ganti file`, `Parsing ulang`, `Reset ke hasil parser`, and standalone `Indeks ulang` must not exist on the detail route or in detail-only server actions.
- The parser review route remains available only for the initial unapproved file-ingestion workflow; its reset/reparse behavior must not leak into the integrated detail editor.
- Saving is explicit through `Simpan & indeks ulang`. There is no autosave, and editing remains enabled while a save request or indexing job is running.
- Normalize CRLF and lone CR to LF before validation, byte measurement, hashing, upload, persistence, and indexing.
- A normalized title must be 2–200 characters. Normalized Markdown must be non-empty and at most 20 MiB (`20 * 1024 * 1024` UTF-8 bytes).
- `content_checksum` is lowercase SHA-256 over the exact normalized Markdown bytes stored in the private object and later sent to LightRAG.
- Every new snapshot path contains institution ID, source ID, revision UUID, and checksum. Upload uses `upsert: false` in the private `knowledge-files` bucket.
- A successful save creates a new immutable revision even when title and Markdown equal the latest snapshot; this is the retry mechanism after indexing failure.
- `latest_revision_id` is the only revision eligible for new activation. `active_revision_id` continues serving until the latest revision completes an atomic LightRAG cutover.
- A later save supersedes every pending or processing index job for the previous latest revision. Lost leases abort external work and trigger idempotent cleanup of non-serving mappings.
- Index failure or supersession never moves `active_revision_id` and never deletes the currently serving mapping.
- Source deletion makes the source inactive and invalidates activation eligibility before asynchronous mapping deletion; original and revision artifacts follow retention policy instead of immediate recursive deletion.
- Backfill may copy or serialize only already-stored results. It must not invoke the parser, LightRAG indexing, Firecrawl, public URL fetch, or original-file extraction.
- Detail reads, status reads, saves, conflict reloads, overwrites, signed original access, and deletes must filter both `institution_id` and `source_id` after active-institution-admin authorization.
- Raw Markdown, original content, signed URLs, credentials, tokens, and Storage object paths must never enter logs or audit metadata. Logs use bounded safe error codes; audit metadata may contain IDs, revision number, checksum, and result.
- Audit actions are exactly `knowledge.source.edit_started`, `knowledge.source.edit_indexed`, `knowledge.source.edit_failed`, and `knowledge.source.edit_superseded` for this lifecycle.
- Markdown preview executes no raw HTML, scripts, event handlers, `javascript:` URLs, remote images, forms, iframes, or dangerous attributes.
- User-visible action/status copy is exactly `Batalkan perubahan`, `Simpan & indeks ulang`, `Belum disimpan`, `Menyimpan...`, `Mengindeks versi N`, `Siap`, `Gagal indeks — simpan lagi untuk mencoba kembali`, and `Konten berubah di sesi lain`.
- Preserve the exact success result `{ revisionId: string, editVersion: number, jobId: string, status: "indexing" }`.
- Use functional React state updates for request completions, derive `dirty` rather than mirroring it in state, defer expensive preview rendering, and use transitions only for non-urgent status refreshes.
- Do not add a runtime dependency; the repository already contains all required packages.
- All exposed tables use RLS and explicit privileges. Every privileged function uses `security definer set search_path = ''`, validates its caller or is service-role-only, revokes execution from `PUBLIC`/`anon`/`authenticated` unless deliberately exposed, and grants only the narrow required role.
- Every lifecycle mutation uses the repository's source-first lock order: source, revision, job, then mapping rows. A function may read an ID without a lock to locate the source, but must reacquire and validate all rows in that order before mutation.
- Create each SQL migration with `npx supabase migration new <name> --workdir systems/platform/web` and keep the CLI-emitted timestamp.
- Run local database tests with Supabase CLI v2.109.1 syntax. Regenerate `lib/supabase/database.types.ts` after the final schema shape changes.
- Preserve unrelated working-tree changes. Before every commit, run `git status --short` and stage only files listed by the active task.

---

## File Structure

### New files

- `systems/platform/web/lib/knowledge/editor-state.ts` — pure editor reducer, sent-snapshot bookkeeping, and derived dirty-state helpers.
- `systems/platform/web/lib/knowledge/access.ts` — shared server-only active-admin and tenant/source authorization.
- `systems/platform/web/lib/knowledge/editing.ts` — server-only authorization, validation, immutable upload, save RPC, conflict mapping, and orphan compensation.
- `systems/platform/web/lib/knowledge/detail.ts` — authorized detail/status queries and checksum-verified snapshot reads.
- `systems/platform/web/lib/knowledge/snapshots.ts` — normalized Markdown bytes, immutable path construction, snapshot download verification, and legacy backfill resolution.
- `systems/platform/web/components/knowledge/markdown-preview.tsx` — shared, inert Markdown renderer for detail and parser review.
- `systems/platform/web/components/knowledge/knowledge-source-detail.tsx` — client shell that coordinates editor state, status polling, conflicts, and unsaved-change warnings.
- `systems/platform/web/components/knowledge/knowledge-editor.tsx` — accessible title/Markdown fields, editor/preview tabs, reset, and explicit save controls.
- `systems/platform/web/components/knowledge/knowledge-metadata-panel.tsx` — read-only source metadata.
- `systems/platform/web/components/knowledge/knowledge-processing-status.tsx` — latest versus active revision and latest-job presentation.
- `systems/platform/web/components/knowledge/knowledge-danger-zone.tsx` — isolated delete confirmation.
- `systems/platform/web/scripts/backfill-knowledge-revision-snapshots.ts` — inventory/apply/verify command for already-stored legacy results.
- `systems/platform/web/tests/unit/knowledge-editor-state.test.ts` — reducer, in-flight typing, reset, conflict, and dirty-state tests.
- `systems/platform/web/tests/unit/knowledge-editing.test.ts` — normalization, validation, checksum, path, upload/RPC compensation, and safe-error tests.
- `systems/platform/web/tests/unit/knowledge-snapshots.test.ts` — file/text/web/legacy-URL resolver and checksum tests.
- `systems/platform/web/tests/components/markdown-preview.test.tsx` — active-content stripping tests.
- `systems/platform/web/tests/components/knowledge-editor.test.tsx` — editor accessibility and asynchronous state tests.
- `systems/platform/web/tests/components/knowledge-source-detail.test.tsx` — status polling, conflict recovery, navigation warning, and delete composition tests.
- `systems/platform/web/tests/integration/knowledge-inline-editing.test.ts` — tenant, concurrency, latest-wins, failure, retry, and delete lifecycle tests.
- `systems/platform/web/tests/integration/knowledge-snapshot-backfill.test.ts` — idempotent legacy snapshot and tenant/checksum verification tests.
- `systems/platform/web/tests/e2e/knowledge-inline-editing.spec.ts` — file/text/web edit, concurrent save, retry, and serving-cutover browser journeys.
- `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql` — pgTAP schema, privilege, state-machine, and atomic-cutover assertions.
- `docs/operations/knowledge-inline-editing.md` — staged deployment, backfill, observability, retry, retention, and rollback runbook.
- `docs/quality/knowledge-inline-editing-acceptance.md` — acceptance matrix and redacted evidence template.

Create these migrations only through the Supabase CLI and use the timestamps it emits:

- `systems/platform/web/supabase/migrations/*_knowledge_inline_editing_expand.sql` — additive enum values, nullable payload columns, pointers, constraints, and indexes.
- `systems/platform/web/supabase/migrations/*_knowledge_inline_editing_lifecycle.sql` — save, claim, supersession, activation, failure, deletion, audit, and backfill RPCs.
- `systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_support.sql` — snapshot-complete file approval, text/URL creation, and web promotion functions kept compatible during rollout.
- `systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_enforcement.sql` — final removal of incomplete revision entry points after backfill and observation gates.

### Modified files

- `systems/platform/web/package.json` — backfill inventory/apply/verify scripts.
- `systems/platform/web/lib/auth/access.ts` — enforce `institution_admin` rather than active membership alone.
- `systems/platform/web/lib/knowledge/schema.ts` — edit input schema and canonical newline/byte validation exports.
- `systems/platform/web/lib/knowledge/types.ts` — revision/job/detail/action/editor contracts.
- `systems/platform/web/lib/knowledge/service.ts` — immutable new-source creation, safe deletion, and removal of replace/manual-reindex/object-pruning paths.
- `systems/platform/web/lib/knowledge/batches.ts` — file draft creation without an incomplete revision.
- `systems/platform/web/lib/knowledge/review.ts` — approval creates the first complete snapshot revision; detail-only retry/reparse exports disappear.
- `systems/platform/web/lib/knowledge/extract.ts` — deterministic Markdown serialization for one-time new URL acquisition.
- `systems/platform/web/lib/knowledge/queries.ts` — new statuses and `web` collection filter coverage.
- `systems/platform/web/lib/knowledge/demo-data.ts` — expanded detail fixture.
- `systems/platform/web/lib/lightrag/lifecycle.ts` — activation result, post-upload guard, and non-serving mapping cleanup.
- `systems/platform/web/lib/lightrag/citations.ts` — project the serving revision's title snapshot and accept `web` without changing citation shape.
- `systems/platform/web/lib/web-scraping/moderation.ts` — web promotion indexes the normalized stored Markdown snapshot.
- `systems/platform/web/worker/knowledge-worker.ts` — nullable parse revision, `web` kind, snapshot-first indexing, latest guards, and superseded termination.
- `systems/platform/web/lib/supabase/database.types.ts` — generated schema/RPC types.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts` — save/detail/status actions and removal of detail-only mutations.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx` — `web` kind filter coverage.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx` — authenticated editable detail composition.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts` — active-admin authorization before signing or serving the immutable original.
- `systems/platform/web/components/knowledge/review-workspace.tsx` — shared preview renderer while retaining pre-approval workflow.
- `systems/platform/web/components/knowledge/knowledge-collection.tsx` — `web` label/filter and status handling.
- `systems/platform/web/hooks/use-unsaved-changes.ts` — optional Knowledge-specific warning copy without weakening current callers.
- `systems/platform/web/tests/unit/knowledge-schema.test.ts`
- `systems/platform/web/tests/unit/knowledge-service.test.ts`
- `systems/platform/web/tests/unit/knowledge-review.test.ts`
- `systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts`
- `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`
- `systems/platform/web/tests/unit/lightrag-citations.test.ts`
- `systems/platform/web/tests/unit/access-policy.test.ts`
- `systems/platform/web/tests/contract/knowledge-worker.test.ts`
- `systems/platform/web/tests/components/review-workspace.test.tsx`
- `systems/platform/web/tests/integration/knowledge-parse-review.test.ts`
- `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`
- `systems/platform/web/tests/integration/storage.test.ts`
- `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- `systems/platform/web/tests/integration/security-boundaries.test.ts`
- `systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts`
- `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`

### Deleted files

- `systems/platform/web/components/knowledge/source-detail.tsx` — replaced by the focused editor, metadata, status, and danger components.
- `systems/platform/web/tests/components/source-detail.test.tsx` — replaced by focused editor/detail component suites.

### Responsibility boundaries

- `schema.ts` and `snapshots.ts` define canonical bytes. No action, worker, or backfill path implements its own newline or SHA-256 rule.
- `access.ts` is the shared server authorization boundary for Knowledge services; actions still authenticate first, and every service repeats role/tenant/source checks through it.
- `editing.ts` owns the upload-before-RPC compensation boundary. SQL owns source locking, version comparison, sequential revision numbering, supersession, pointer movement, job creation, and audit persistence.
- `detail.ts` is the sole editable-detail reader. It authenticates first, scopes source and revision reads by tenant, downloads private Markdown server-side, and verifies the stored checksum before returning text.
- `editor-state.ts` is framework-independent. UI components dispatch request snapshots and server results but never hand-edit server/draft baselines.
- `knowledge-worker.ts` orchestrates leases and dispatch. `lightrag/lifecycle.ts` owns LightRAG mapping creation/polling and reports whether guarded activation succeeded.
- `snapshots.ts` resolves legacy data without side effects. The backfill command performs Storage copies/uploads and invokes one idempotent service-role RPC per source.
- The SQL lifecycle functions are authoritative for latest-wins. TypeScript prechecks reduce wasted work but are never the final activation boundary.
- `markdown-preview.tsx` is the only Markdown renderer used by both detail and parser review.
- Original-source deletion and revision-snapshot retention are separate concerns. Detail deletion schedules mapping removal and marks the source inactive; it does not recursively remove the source prefix.

---

### Task 1: Define canonical edit contracts and request-safe editor state

**Files:**

- Modify: `systems/platform/web/lib/knowledge/schema.ts`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Create: `systems/platform/web/lib/knowledge/editor-state.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-schema.test.ts`
- Create: `systems/platform/web/tests/unit/knowledge-editor-state.test.ts`

**Interfaces:**

- Consumes: existing `sourceTitle`, `sourceIdSchema`, and `KnowledgeSourceListItem`.
- Produces:
  - `normalizeKnowledgeMarkdown(value: string): string`
  - `knowledgeEditSchema` with `title` and `markdown`
  - `knowledgeMarkdownBytes(markdown: string): Uint8Array`
  - `KnowledgeJobStatus` including `superseded`
  - `KnowledgeContentState`, `KnowledgeRevisionSummary`, `KnowledgeJobSummary`, `KnowledgeProcessingSnapshot`, and expanded `KnowledgeSourceDetail`
  - `KnowledgeSaveSuccess` and `KnowledgeSaveResult`
  - `createKnowledgeEditorState`, `captureKnowledgeSave`, `knowledgeEditorReducer`, and `isKnowledgeEditorDirty`

- [ ] **Step 1: Write failing canonical-input and editor-state tests**

  Add these cases:

  ```ts
  import { describe, expect, it } from "vitest";
  import {
    knowledgeEditSchema,
    knowledgeMarkdownBytes,
    normalizeKnowledgeMarkdown,
  } from "@/lib/knowledge/schema";
  import {
    captureKnowledgeSave,
    createKnowledgeEditorState,
    isKnowledgeEditorDirty,
    knowledgeEditorReducer,
  } from "@/lib/knowledge/editor-state";

  describe("canonical knowledge editing", () => {
    it("normalizes every newline form before measuring bytes", () => {
      expect(normalizeKnowledgeMarkdown("A\r\nB\rC")).toBe("A\nB\nC");
      expect(new TextDecoder().decode(knowledgeMarkdownBytes("A\r\nB"))).toBe("A\nB");
    });

    it("rejects blank and over-20-MiB canonical Markdown", () => {
      expect(knowledgeEditSchema.safeParse({ title: "Valid", markdown: " \n " }).success).toBe(false);
      const exactLimit = "a".repeat(20 * 1024 * 1024);
      expect(knowledgeEditSchema.safeParse({ title: "OK", markdown: exactLimit }).success).toBe(true);
      const oversized = "a".repeat(20 * 1024 * 1024 + 1);
      expect(knowledgeEditSchema.safeParse({ title: "Valid", markdown: oversized }).success).toBe(false);
    });

    it("trims titles and enforces the 2–200 character boundary", () => {
      expect(knowledgeEditSchema.parse({ title: "  AB  ", markdown: "Isi" }).title).toBe("AB");
      expect(knowledgeEditSchema.safeParse({ title: "A", markdown: "Isi" }).success).toBe(false);
      expect(knowledgeEditSchema.safeParse({ title: "A".repeat(200), markdown: "Isi" }).success).toBe(true);
      expect(knowledgeEditSchema.safeParse({ title: "A".repeat(201), markdown: "Isi" }).success).toBe(false);
    });
  });

  describe("knowledge editor state", () => {
    it("keeps typing performed after a save request started", () => {
      let state = createKnowledgeEditorState({
        title: "Judul awal",
        markdown: "Versi awal",
        editVersion: 4,
      });
      state = knowledgeEditorReducer(state, { type: "draftMarkdownChanged", value: "Terkirim" });
      const sent = captureKnowledgeSave(state);
      state = knowledgeEditorReducer(state, { type: "saveStarted" });
      state = knowledgeEditorReducer(state, { type: "draftMarkdownChanged", value: "Ketikan baru" });
      state = knowledgeEditorReducer(state, {
        type: "saveSucceeded",
        sent,
        result: { revisionId: crypto.randomUUID(), editVersion: 5, jobId: crypto.randomUUID(), status: "indexing" },
      });

      expect(state.serverMarkdown).toBe("Terkirim");
      expect(state.draftMarkdown).toBe("Ketikan baru");
      expect(state.serverEditVersion).toBe(5);
      expect(isKnowledgeEditorDirty(state)).toBe(true);
    });
  });
  ```

- [ ] **Step 2: Run the focused tests and confirm the missing exports fail**

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-schema.test.ts tests/unit/knowledge-editor-state.test.ts
  ```

  Expected: FAIL because the canonical edit helpers and editor reducer do not exist.

- [ ] **Step 3: Add exact public contracts**

  Add this schema behavior:

  ```ts
  export const MAX_KNOWLEDGE_MARKDOWN_BYTES = 20 * 1024 * 1024;

  export function normalizeKnowledgeMarkdown(value: string): string {
    return value.replace(/\r\n?/g, "\n");
  }

  export function knowledgeMarkdownBytes(value: string): Uint8Array {
    return new TextEncoder().encode(normalizeKnowledgeMarkdown(value));
  }

  export const knowledgeEditSchema = z.object({
    title: sourceTitle,
    markdown: z.string().transform(normalizeKnowledgeMarkdown).superRefine((value, context) => {
      if (value.trim().length === 0) {
        context.addIssue({ code: "custom", message: "Markdown tidak boleh kosong." });
      }
      if (new TextEncoder().encode(value).byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) {
        context.addIssue({ code: "custom", message: "Markdown maksimal 20 MiB." });
      }
    }),
  });
  ```

  Define these exact result shapes in `types.ts`:

  ```ts
  export type KnowledgeJobStatus =
    | "pending"
    | "processing"
    | "ready"
    | "completed"
    | "failed"
    | "superseded";

  export type KnowledgeProcessingStatus =
    | "uploaded" | "parsing" | "awaiting_review" | "rejected" | "approved"
    | "indexing" | "ready" | "parse_failed" | "index_failed"
    | "pending" | "processing" | "failed" | "superseded";

  export type KnowledgeContentState = "available" | "content_unavailable";

  export type KnowledgeRevisionSummary = {
    id: string;
    revisionNumber: number;
    status: KnowledgeProcessingStatus;
    createdAt: string;
    supersededAt: string | null;
  };

  export type KnowledgeJobSummary = {
    id: string;
    status: KnowledgeJobStatus;
    progress: number;
    error: { code: string; message: string } | null;
  };

  export type KnowledgeProcessingSnapshot = {
    sourceStatus: KnowledgeProcessingStatus;
    updatedAt: string;
    editVersion: number;
    latestRevisionId: string | null;
    activeRevisionId: string | null;
    latestRevision: KnowledgeRevisionSummary | null;
    activeRevision: KnowledgeRevisionSummary | null;
    latestJob: KnowledgeJobSummary | null;
  };

  type KnowledgeSourceDetailBase = KnowledgeSourceListItem & {
    mimeType: string | null;
    byteSize: number | null;
    sourceUrl: string | null;
    isActive: boolean;
    errorCode: string | null;
    errorMessage: string | null;
    editVersion: number;
    latestRevisionId: string | null;
    activeRevisionId: string | null;
    latestRevision: KnowledgeRevisionSummary | null;
    activeRevision: KnowledgeRevisionSummary | null;
    latestJob: KnowledgeJobSummary | null;
    reviewAvailable: boolean;
  };

  export type KnowledgeSourceDetail = KnowledgeSourceDetailBase & (
    | { contentState: "available"; markdown: string }
    | { contentState: "content_unavailable"; markdown: null }
  );

  export type KnowledgeSaveSuccess = {
    revisionId: string;
    editVersion: number;
    jobId: string;
    status: "indexing";
  };

  export type KnowledgeSaveResult =
    | KnowledgeSaveSuccess
    | {
        error: {
          code: "VERSION_CONFLICT" | "VALIDATION" | "STORAGE" | "UNAVAILABLE";
          message: string;
          currentEditVersion?: number;
        };
      };
  ```

- [ ] **Step 4: Implement the pure reducer without mirrored dirty state**

  Use this state/action boundary:

  ```ts
  import type { KnowledgeSaveSuccess } from "./types";
  import { knowledgeEditSchema } from "./schema";

  export type KnowledgeSaveSnapshot = {
    title: string;
    markdown: string;
    expectedEditVersion: number;
  };

  export type KnowledgeEditorState = {
    serverTitle: string;
    serverMarkdown: string;
    serverEditVersion: number;
    draftTitle: string;
    draftMarkdown: string;
    saveState: "idle" | "saving" | "saved" | "error";
    conflictEditVersion: number | null;
    message: string | null;
  };

  export function captureKnowledgeSave(state: KnowledgeEditorState): KnowledgeSaveSnapshot {
    const parsed = knowledgeEditSchema.parse({
      title: state.draftTitle,
      markdown: state.draftMarkdown,
    });
    return {
      title: parsed.title,
      markdown: parsed.markdown,
      expectedEditVersion: state.serverEditVersion,
    };
  }

  export function isKnowledgeEditorDirty(state: KnowledgeEditorState): boolean {
    return state.draftTitle !== state.serverTitle || state.draftMarkdown !== state.serverMarkdown;
  }
  ```

  Implement actions for title/Markdown changes, `saveStarted`, `saveSucceeded` with its sent snapshot, safe error, conflict, reset-to-server, load-latest, and clear-message. On `saveSucceeded`, assign `serverTitle`/`serverMarkdown` from `action.sent` and leave both draft fields untouched.

- [ ] **Step 5: Run the focused unit tests**

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-schema.test.ts tests/unit/knowledge-editor-state.test.ts
  npm run typecheck
  ```

  Expected: both test files PASS and TypeScript exits `0`.

- [ ] **Step 6: Commit the contracts**

  ```bash
  git status --short
  git add systems/platform/web/lib/knowledge/schema.ts systems/platform/web/lib/knowledge/types.ts systems/platform/web/lib/knowledge/editor-state.ts systems/platform/web/tests/unit/knowledge-schema.test.ts systems/platform/web/tests/unit/knowledge-editor-state.test.ts
  git commit -m "feat(knowledge): define inline edit contracts"
  ```

---

### Task 2: Add the backward-compatible revision snapshot schema

**Files:**

- Create: `systems/platform/web/supabase/migrations/*_knowledge_inline_editing_expand.sql`
- Create: `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql`
- Modify: `systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**

- Consumes: existing `knowledge_sources`, `knowledge_source_revisions`, `knowledge_jobs`, `knowledge_parse_drafts`, `processing_status`, and `job_status`.
- Produces:
  - `knowledge_sources.latest_revision_id uuid` and `edit_version integer`
  - snapshot payload and supersession columns on revisions
  - `knowledge_jobs.superseded_at`
  - nullable parser-only `revision_id` linkage
  - enum value `superseded` in both lifecycle enums
  - tenant-safe indexes and foreign keys used by Tasks 3–10

- [ ] **Step 1: Add a migration-contract test that names every required column and index**

  Extend `knowledge-job-lifecycle-migration.test.ts` to read the ordered migration corpus and assert:

  ```ts
  expect(sql).toContain("add value if not exists 'superseded'");
  expect(sql).toMatch(/latest_revision_id\s+uuid/i);
  expect(sql).toMatch(/edit_version\s+integer\s+not null\s+default 0/i);
  expect(sql).toMatch(/title_snapshot\s+text/i);
  expect(sql).toMatch(/content_storage_bucket\s+text/i);
  expect(sql).toMatch(/content_storage_path\s+text/i);
  expect(sql).toMatch(/superseded_at\s+timestamptz/i);
  expect(sql).toContain("knowledge_revisions_complete_payload_check");
  expect(sql).toContain("knowledge_sources_latest_revision_idx");
  expect(sql).toContain("knowledge_jobs_claimable_idx");
  expect(sql).toContain("knowledge_revisions_created_by_idx");
  ```

- [ ] **Step 2: Run the migration-contract test and confirm it fails**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-job-lifecycle-migration.test.ts
  ```

  Expected: FAIL on the first absent inline-editing schema token.

- [ ] **Step 3: Create the expansion migration using the CLI**

  From the repository root:

  ```bash
  npx supabase migration new knowledge_inline_editing_expand --workdir systems/platform/web
  ```

  Expected: one new timestamped SQL file ending in `_knowledge_inline_editing_expand.sql`. Use that emitted filename everywhere in the commit; do not rename its prefix.

- [ ] **Step 4: Add only additive DDL in the expansion migration**

  The migration must perform these concrete operations:

  ```sql
  alter type public.job_status add value if not exists 'superseded';
  alter type public.processing_status add value if not exists 'superseded';

  alter table public.knowledge_sources
    add column if not exists latest_revision_id uuid,
    add column if not exists edit_version integer not null default 0,
    add constraint knowledge_sources_edit_version_check check (edit_version >= 0);

  alter table public.knowledge_source_revisions
    add column if not exists title_snapshot text,
    add column if not exists content_storage_bucket text default 'knowledge-files',
    add column if not exists content_storage_path text,
    add column if not exists superseded_at timestamptz,
    add column if not exists created_by uuid references public.profiles(id) on delete set null,
    add constraint knowledge_revisions_title_snapshot_check
      check (title_snapshot is null or char_length(btrim(title_snapshot)) between 2 and 200),
    add constraint knowledge_revisions_complete_payload_check
      check (
        (title_snapshot is null and content_storage_path is null)
        or
        (
          title_snapshot is not null
          and content_storage_bucket is not null
          and content_storage_path is not null
          and content_checksum ~ '^[0-9a-f]{64}$'
        )
      );

  alter table public.knowledge_jobs
    add column if not exists superseded_at timestamptz,
    alter column revision_id drop not null;

  alter table public.knowledge_parse_drafts
    alter column revision_id drop not null;
  ```

  Recreate the job operation-shape check so `parse_document` requires a draft and permits `revision_id is null`, while `index_revision` requires a revision and no mapping, and `delete_document` requires both revision and mapping. Recreate lease/terminal-state checks so `superseded` requires null lease ownership, non-null `superseded_at`/`completed_at`, and cannot be reclaimed. Add a composite unique key on `knowledge_source_revisions(institution_id, source_id, id)`, replace the existing active-pointer foreign key with `(institution_id, id, active_revision_id)`, and add the same composite latest-pointer foreign key. Neither pointer may cross source or tenant.

  Add these indexes:

  ```sql
  create index if not exists knowledge_sources_latest_revision_idx
    on public.knowledge_sources (institution_id, id, latest_revision_id)
    where latest_revision_id is not null;

  create index if not exists knowledge_revisions_incomplete_payload_idx
    on public.knowledge_source_revisions (institution_id, source_id, revision_number desc)
    where content_storage_path is null;

  create index if not exists knowledge_revisions_created_by_idx
    on public.knowledge_source_revisions (created_by)
    where created_by is not null;

  create index if not exists knowledge_jobs_claimable_idx
    on public.knowledge_jobs (available_at, created_at, id)
    where status = 'pending';
  ```

  Keep snapshot columns nullable for legacy rows. Do not add a table-wide non-null conversion.

- [ ] **Step 5: Write pgTAP expansion and tenant-linkage assertions**

  Start `knowledge_inline_editing.test.sql` with a planned count and assertions for columns, enum labels, defaults, checks, indexes, nullable parse revision linkage, and a cross-source latest pointer rejection:

  ```sql
  begin;
  select plan(13);

  select has_column('public', 'knowledge_sources', 'latest_revision_id');
  select has_column('public', 'knowledge_sources', 'edit_version');
  select has_column('public', 'knowledge_source_revisions', 'title_snapshot');
  select has_column('public', 'knowledge_source_revisions', 'content_storage_bucket');
  select has_column('public', 'knowledge_source_revisions', 'content_storage_path');
  select has_column('public', 'knowledge_source_revisions', 'superseded_at');
  select has_column('public', 'knowledge_jobs', 'superseded_at');
  select col_is_null('public', 'knowledge_jobs', 'revision_id');
  select col_is_null('public', 'knowledge_parse_drafts', 'revision_id');
  select has_index('public', 'knowledge_sources', 'knowledge_sources_latest_revision_idx');
  select has_index('public', 'knowledge_source_revisions', 'knowledge_revisions_incomplete_payload_idx');
  select has_index('public', 'knowledge_source_revisions', 'knowledge_revisions_created_by_idx');
  select has_index('public', 'knowledge_jobs', 'knowledge_jobs_claimable_idx');

  select * from finish();
  rollback;
  ```

  Increase `plan()` as concrete enum, constraint, and tenant-linkage assertions are appended. Include cross-source rejection tests for both active and latest pointers; the final planned count must equal the assertion count.

- [ ] **Step 6: Reset the local database and run pgTAP**

  ```bash
  npx supabase db reset --local --workdir systems/platform/web
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  ```

  Expected: reset succeeds and pgTAP reports every planned assertion as `ok`.

- [ ] **Step 7: Regenerate database types and rerun focused checks**

  ```bash
  npx supabase gen types --local --lang typescript --schema public --workdir systems/platform/web > /tmp/knowledge-inline-database.types.ts
  cp /tmp/knowledge-inline-database.types.ts systems/platform/web/lib/supabase/database.types.ts
  cd systems/platform/web
  npm test -- tests/unit/knowledge-job-lifecycle-migration.test.ts
  npm run typecheck
  ```

  Expected: migration contract PASS and TypeScript exits `0`. Inspect the generated diff to confirm both enum unions and all new columns are present.

- [ ] **Step 8: Commit the additive schema**

  ```bash
  git status --short
  git add systems/platform/web/supabase/migrations/*_knowledge_inline_editing_expand.sql systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts systems/platform/web/lib/supabase/database.types.ts
  git commit -m "feat(knowledge): add immutable revision snapshot schema"
  ```

---

### Task 3: Implement optimistic save and latest-wins database transitions

**Files:**

- Create: `systems/platform/web/supabase/migrations/*_knowledge_inline_editing_lifecycle.sql`
- Modify: `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql`
- Modify: `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**

- Consumes: Task 2 columns/enums and existing audit, mapping, and job tables.
- Produces:
  - `private.assert_knowledge_admin(uuid, uuid) returns void`
  - `save_knowledge_source_revision(uuid, uuid, uuid, uuid, integer, text, text, text, text)`
  - `is_knowledge_job_latest(uuid, text) returns boolean`
  - `finalize_superseded_knowledge_job(uuid, uuid[]) returns void`
  - guarded `activate_lightrag_revision(uuid, text, uuid[]) returns boolean`
  - latest-aware `fail_knowledge_job(uuid, text, jsonb, boolean) returns void`
  - deletion and claim behavior that cannot reactivate inactive/superseded work
  - `backfill_knowledge_revision_snapshot` and `finalize_knowledge_snapshot_backfill` for Task 6

- [ ] **Step 1: Add failing state-machine pgTAP cases**

  Create fixtures for two active institution admins, one outsider, two sources, an old ready revision, a serving mapping, and an active pointer. Add named assertions covering:

  ```sql
  select throws_ok(
    $$ select * from public.save_knowledge_source_revision(
      :'outsider_id'::uuid,
      :'institution_id'::uuid,
      :'source_id'::uuid,
      gen_random_uuid(),
      0,
      'Judul aman',
      'knowledge-files',
      'tenant/source/revisions/revision/checksum.md',
      repeat('a', 64)
    ) $$,
    '42501',
    'Actor is not an active institution administrator'
  );

  select is(
    (select edit_version from public.knowledge_sources where id = :'source_id'::uuid),
    0,
    'a rejected actor cannot advance edit_version'
  );
  ```

  Then call the save RPC as the valid admin and assert:

  - revision number is old maximum plus one;
  - `latest_revision_id` points to the new revision;
  - `active_revision_id` still points to the old revision;
  - source title, status `indexing`, and `edit_version = 1` change atomically;
  - the old eligible index job and revision are superseded with timestamps;
  - one pending `index_revision` job exists for the new revision;
  - `knowledge.source.edit_started` and `knowledge.source.edit_superseded` metadata contain IDs/checksum but no Markdown or Storage path.

  Add a second call with stale `expected_edit_version = 0` and assert SQLSTATE `40001` with a machine-readable `VERSION_CONFLICT:1` message and no extra revision/job. Save again with version `1` and identical title/checksum, then assert a distinct revision/job exists.

- [ ] **Step 2: Add failing activation, failure, and deletion integration cases**

  Extend `lightrag-control-plane.test.ts` with test-local helpers that wrap the real local RPC/table reads:

  ```ts
  async function activate(jobId: string, mappingId: string): Promise<boolean> {
    const { data, error } = await admin.rpc("activate_lightrag_revision", {
      job_id: jobId,
      worker_id: workerId,
      expected_mapping_ids: [mappingId],
    });
    if (error) throw error;
    return data === true;
  }

  async function readActiveRevision(sourceId: string): Promise<string | null> {
    const { data, error } = await admin
      .from("knowledge_sources")
      .select("active_revision_id")
      .eq("id", sourceId)
      .single();
    if (error) throw error;
    return data.active_revision_id;
  }

  async function readJobStatus(jobId: string): Promise<string> {
    const { data, error } = await admin
      .from("knowledge_jobs")
      .select("status")
      .eq("id", jobId)
      .single();
    if (error) throw error;
    return data.status;
  }
  ```

  Add the remaining helpers explicitly:

  ```ts
  async function readMappingState(mappingId: string): Promise<string> {
    const { data, error } = await admin
      .from("lightrag_document_mappings")
      .select("state")
      .eq("id", mappingId)
      .single();
    if (error) throw error;
    return data.state;
  }

  async function readSourceStatus(sourceId: string): Promise<string> {
    const { data, error } = await admin
      .from("knowledge_sources")
      .select("status")
      .eq("id", sourceId)
      .single();
    if (error) throw error;
    return data.status;
  }

  async function failIndexJob(
    jobId: string,
    failure: { code: string; message: string },
  ): Promise<void> {
    const { error } = await admin.rpc("fail_knowledge_job", {
      job_id: jobId,
      worker_id: workerId,
      failure,
      retryable: true,
    });
    if (error) throw error;
  }
  ```

  Then add these explicit expectations:

  ```ts
  expect(await activate(jobN, mappingN)).toBe(false);
  expect(await readActiveRevision(sourceId)).toBe(revisionServing);
  expect(await readJobStatus(jobN)).toBe("superseded");

  expect(await activate(jobNPlusOne, mappingNPlusOne)).toBe(true);
  expect(await readActiveRevision(sourceId)).toBe(revisionNPlusOne);
  expect(await readMappingState(mappingNPlusOne)).toBe("serving");
  expect(await readMappingState(mappingServing)).toBe("deleting");

  await failIndexJob(jobNPlusTwo, { code: "LIGHTRAG_FAILED", message: "Indeks gagal." });
  expect(await readActiveRevision(sourceId)).toBe(revisionNPlusOne);
  expect(await readSourceStatus(sourceId)).toBe("index_failed");
  ```

  Add a delete-during-index case asserting `is_active = false` immediately, every pending/processing index job is superseded, guarded activation returns false, and the serving mapping is queued for deletion without deleting audit rows or Storage metadata.

- [ ] **Step 3: Run database tests and confirm lifecycle functions are absent**

  ```bash
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  cd systems/platform/web
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/lightrag-control-plane.test.ts
  ```

  Expected: FAIL because `save_knowledge_source_revision` and the new guarded behavior are absent.

- [ ] **Step 4: Create the lifecycle migration using the CLI**

  ```bash
  npx supabase migration new knowledge_inline_editing_lifecycle --workdir systems/platform/web
  ```

  Expected: one new timestamped migration ending in `_knowledge_inline_editing_lifecycle.sql` and ordered after Task 2, allowing this migration to use the new enum labels.

- [ ] **Step 5: Implement the transactional save RPC**

  Use this exact signature and result:

  ```sql
  create or replace function private.assert_knowledge_admin(
    p_actor_id uuid,
    p_institution_id uuid
  )
  returns void
  language plpgsql
  security definer
  set search_path = ''
  as $$
  begin
    if not exists (
      select 1
      from public.institution_members m
      join public.institutions i on i.id = m.institution_id
      join public.profiles p on p.id = m.user_id
      where m.user_id = p_actor_id
        and m.institution_id = p_institution_id
        and m.role = 'institution_admin'
        and m.status = 'active'
        and i.status = 'active'
        and p.disabled_at is null
    ) then
      raise exception using
        errcode = '42501',
        message = 'Actor is not an active institution administrator';
    end if;
  end;
  $$;

  create or replace function public.save_knowledge_source_revision(
    p_actor_id uuid,
    p_target_institution_id uuid,
    p_source_id uuid,
    p_revision_id uuid,
    p_expected_edit_version integer,
    p_title_snapshot text,
    p_content_storage_bucket text,
    p_content_storage_path text,
    p_content_checksum text
  )
  returns table (
    revision_id uuid,
    revision_number integer,
    edit_version integer,
    job_id uuid
  )
  language plpgsql
  security definer
  set search_path = ''
  as $$
  declare
    locked_source public.knowledge_sources%rowtype;
    next_revision_number integer;
    created_job_id uuid := gen_random_uuid();
    superseded_job record;
  begin
    perform private.assert_knowledge_admin(p_actor_id, p_target_institution_id);

    select * into locked_source
    from public.knowledge_sources s
    where s.id = p_source_id
      and s.institution_id = p_target_institution_id
      and s.is_active = true
    for update;

    if not found then
      raise exception using errcode = 'P0002', message = 'Knowledge source not found';
    end if;
    if locked_source.edit_version <> p_expected_edit_version then
      raise exception using errcode = '40001', message = 'VERSION_CONFLICT:' || locked_source.edit_version::text;
    end if;
    if char_length(btrim(p_title_snapshot)) not between 2 and 200
       or p_content_storage_bucket <> 'knowledge-files'
       or p_content_checksum !~ '^[0-9a-f]{64}$'
       or p_content_storage_path <> concat(
         p_target_institution_id::text, '/',
         p_source_id::text, '/revisions/',
         p_revision_id::text, '/',
         p_content_checksum, '.md'
       ) then
      raise exception using errcode = '22023', message = 'Invalid complete revision payload';
    end if;

    select coalesce(max(r.revision_number), 0) + 1 into next_revision_number
    from public.knowledge_source_revisions r
    where r.institution_id = p_target_institution_id
      and r.source_id = p_source_id;

    update public.knowledge_source_revisions r
    set status = case
          when r.id = locked_source.active_revision_id then r.status
          else 'superseded'
        end,
        superseded_at = coalesce(r.superseded_at, now())
    where r.id = locked_source.latest_revision_id
      and r.institution_id = p_target_institution_id
      and r.source_id = p_source_id;

    for superseded_job in
      update public.knowledge_jobs j
      set status = 'superseded',
          superseded_at = coalesce(j.superseded_at, now()),
          lease_owner = null,
          lease_expires_at = null,
          completed_at = coalesce(j.completed_at, now())
      where j.institution_id = p_target_institution_id
        and j.source_id = p_source_id
        and j.operation = 'index_revision'
        and j.status in ('pending', 'processing')
      returning j.id, j.revision_id
    loop
      insert into public.audit_events (
        institution_id, actor_id, action, object_type, object_id, result, metadata
      ) values (
        p_target_institution_id, p_actor_id, 'knowledge.source.edit_superseded',
        'knowledge_source', p_source_id::text, 'success',
        jsonb_build_object(
          'revision_id', superseded_job.revision_id,
          'job_id', superseded_job.id,
          'superseded_by_revision_id', p_revision_id
        )
      );
    end loop;

    insert into public.knowledge_source_revisions (
      id, institution_id, source_id, revision_number, status, title_snapshot,
      content_storage_bucket, content_storage_path, content_checksum, created_by
    ) values (
      p_revision_id, p_target_institution_id, p_source_id, next_revision_number, 'indexing',
      btrim(p_title_snapshot), p_content_storage_bucket, p_content_storage_path,
      p_content_checksum, p_actor_id
    );

    insert into public.knowledge_jobs (
      id, institution_id, source_id, revision_id, operation, status, progress, max_attempts
    ) values (
      created_job_id, p_target_institution_id, p_source_id, p_revision_id,
      'index_revision', 'pending', 0, 3
    );

    update public.knowledge_sources s
    set title = btrim(p_title_snapshot),
        latest_revision_id = p_revision_id,
        edit_version = s.edit_version + 1,
        status = 'indexing',
        last_error = null,
        updated_at = now()
    where s.id = p_source_id
      and s.institution_id = p_target_institution_id;

    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      p_target_institution_id, p_actor_id, 'knowledge.source.edit_started',
      'knowledge_source', p_source_id::text, 'success',
      jsonb_build_object(
        'revision_id', p_revision_id,
        'revision_number', next_revision_number,
        'job_id', created_job_id,
        'content_checksum', p_content_checksum
      )
    );

    return query
      select p_revision_id, next_revision_number, locked_source.edit_version + 1, created_job_id;
  end;
  $$;
  ```

  Reuse `private.assert_knowledge_admin` from all Knowledge RPCs that accept an actor. Record `knowledge.source.edit_superseded` once for each prior edit job transitioned by this call, using the current actor and only the redacted identifiers shown above.

- [ ] **Step 6: Replace lifecycle helpers with latest-aware behavior**

  Implement all of these rules in the same migration:

  - `claim_knowledge_job` selects only pending jobs and returns `revision_id uuid null` for parse jobs. Its source-status update applies to parse jobs or the source's current latest revision only.
  - `renew_knowledge_job_lease` remains true only for a processing job owned by the worker; a save/delete clears ownership so renewal returns false.
  - `is_knowledge_job_latest(job_id, worker_id)` returns true only when job status is processing, lease matches, source is active, job revision equals `latest_revision_id`, the revision has no `superseded_at`, and its snapshot payload is complete.
  - `finalize_superseded_knowledge_job(job_id, expected_mapping_ids)` reads the job only to locate its source, then locks source, revision, job, and mappings in the global order. It verifies every mapping belongs to the job revision and is not serving, sets the job/revision superseded, and queues idempotent `delete_document` jobs for those mappings.
  - `activate_lightrag_revision` locks source, revision, job, and mapping rows in that order. It returns `false` after calling the same non-serving cleanup transition when any latest/source/job/revision guard is false. It returns `true` only after all expected mappings are processed, atomically flips target mappings/revision to serving, marks the previous active revision not serving, queues deletion for prior serving mappings, moves `active_revision_id`, marks the target ready, completes the job, and writes `knowledge.source.edit_indexed` using revision `created_by`.
  - `fail_knowledge_job` reacquires source, revision, and job in the global order, updates source status/error, and writes `knowledge.source.edit_failed` only when the failed index revision is still latest. An obsolete or superseded job is finalized as superseded without source failure.
  - `deactivate_knowledge_source` first sets `is_active = false`, supersedes every pending/processing parse/index job, prevents further activation, keeps revision/audit rows, and queues deletion of serving mappings.
  - `complete_lightrag_document_delete` marks mapping/job deletion complete and eventually clears the inactive source's serving pointer/state, but does not delete source, revision, audit, original, or snapshot records.
  - Audit metadata is constructed from scalar IDs, revision number, checksum, safe code, and retryability. Never copy `failure.message` into audit metadata.

  Add service-role-only idempotent backfill functions:

  ```sql
  public.backfill_knowledge_revision_snapshot(
    target_institution_id uuid,
    source_id uuid,
    revision_id uuid,
    title_snapshot text,
    content_storage_bucket text,
    content_storage_path text,
    content_checksum text
  ) returns boolean

  public.finalize_knowledge_snapshot_backfill(
    target_institution_id uuid,
    source_id uuid
  ) returns void
  ```

  The first function locks the source before its revision. It may fill a legacy-incomplete payload where title/path are null, replacing a legacy raw-original `content_checksum` with the canonical Markdown checksum. If the supplied revision does not exist, it may insert it only when that source has no revisions, using revision number one; otherwise a missing revision ID is rejected. Once title/path are complete, an exact replay is a no-op and any differing payload raises a checksum conflict. The second chooses the highest complete revision, assigns `latest_revision_id`, sets `edit_version = greatest(edit_version, 1)`, and never changes `active_revision_id`.

- [ ] **Step 7: Apply explicit privileges and verify the exposed surface**

  Append grants/revokes after every function definition:

  ```sql
  revoke all on function public.save_knowledge_source_revision(uuid, uuid, uuid, uuid, integer, text, text, text, text)
    from public, anon, authenticated;
  grant execute on function public.save_knowledge_source_revision(uuid, uuid, uuid, uuid, integer, text, text, text, text)
    to service_role;
  ```

  Repeat with exact signatures for all new service functions. Explicitly grant the minimum `select`/`insert`/`update` privileges required by current server access and keep browser access constrained by RLS. Revoke authenticated execution of `retry_knowledge_source` now; retain service-role compatibility only through Release A, and remove it in Task 10.

- [ ] **Step 8: Reset, run database/integration tests, and regenerate types**

  ```bash
  npx supabase db reset --local --workdir systems/platform/web
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  cd systems/platform/web
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/lightrag-control-plane.test.ts
  cd ../../..
  npx supabase gen types --local --lang typescript --schema public --workdir systems/platform/web > /tmp/knowledge-inline-database.types.ts
  cp /tmp/knowledge-inline-database.types.ts systems/platform/web/lib/supabase/database.types.ts
  ```

  Expected: pgTAP and integration cases PASS; generated types expose the save result, nullable parse revision, boolean activation result, and superseded enum values.

- [ ] **Step 9: Commit the database state machine**

  ```bash
  git status --short
  git add systems/platform/web/supabase/migrations/*_knowledge_inline_editing_lifecycle.sql systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql systems/platform/web/tests/integration/lightrag-control-plane.test.ts systems/platform/web/lib/supabase/database.types.ts
  git commit -m "feat(knowledge): enforce latest-wins revision lifecycle"
  ```

---

### Task 4: Build the authenticated snapshot save and detail services

**Files:**

- Create: `systems/platform/web/lib/knowledge/snapshots.ts`
- Create: `systems/platform/web/lib/knowledge/access.ts`
- Create: `systems/platform/web/lib/knowledge/editing.ts`
- Create: `systems/platform/web/lib/knowledge/detail.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/lib/auth/access.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Create: `systems/platform/web/tests/unit/knowledge-editing.test.ts`
- Create: `systems/platform/web/tests/integration/knowledge-inline-editing.test.ts`
- Modify: `systems/platform/web/tests/integration/security-boundaries.test.ts`

**Interfaces:**

- Consumes: Task 1 schemas/types and Task 3 RPCs.
- Produces:
  - `assertKnowledgeAdminAccess(input: KnowledgeAdminAccessInput): Promise<KnowledgeAdminAccessResult>`
  - `knowledgeRevisionSnapshotPath(input): string`
  - `createKnowledgeSnapshot(input): KnowledgeSnapshot`
  - `downloadVerifiedKnowledgeSnapshot(input): Promise<string>`
  - `uploadThenTransactKnowledgeSnapshot<T>(input, ports): Promise<T>`
  - `saveKnowledgeSourceRevision(input): Promise<KnowledgeSaveResult>`
  - `getKnowledgeSourceDetail(input): Promise<KnowledgeSourceDetail>`
  - `getKnowledgeProcessingSnapshot(input): Promise<KnowledgeProcessingSnapshot>`
  - `saveKnowledgeSourceAction(institutionSlug, input): Promise<KnowledgeSaveResult>`
  - `getKnowledgeSourceDetailAction(institutionSlug: string, sourceId: string): Promise<KnowledgeSourceDetail>`
  - `getKnowledgeProcessingAction(institutionSlug: string, sourceId: string): Promise<KnowledgeProcessingSnapshot>`

- [ ] **Step 1: Correct the action-level administrator boundary**

  Add a failing authorization test proving an active `institution_member` cannot pass `requireInstitutionAdmin`. Introduce a dedicated pure guard and use it inside the existing helper:

  ```ts
  export function authorizeInstitutionAdmin(
    actor: VerifiedActor,
    slug: string,
  ): VerifiedMembership {
    const membership = authorizeWorkspace(actor, slug);
    if (membership.role !== "institution_admin") {
      throw new Error("institution_admin required");
    }
    return membership;
  }

  export async function requireInstitutionAdmin(slug: string) {
    const actor = await getVerifiedActor();
    if (!actor) redirect("/login");
    try {
      return { actor, membership: authorizeInstitutionAdmin(actor, slug) };
    } catch {
      redirect("/login?error=workspace-blocked");
    }
  }
  ```

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/access-policy.test.ts tests/integration/security-boundaries.test.ts
  ```

  Expected: the new member-role case fails first, then passes after the guard is wired.

- [ ] **Step 2: Write failing snapshot primitive tests**

  Cover canonical hashing, immutable path shape, object verification, and path confinement:

  ```ts
  import { createHash } from "node:crypto";
  import { describe, expect, it } from "vitest";
  import {
    createKnowledgeSnapshot,
    knowledgeRevisionSnapshotPath,
  } from "@/lib/knowledge/snapshots";

  const institutionId = "11111111-1111-4111-8111-111111111111";
  const sourceId = "22222222-2222-4222-8222-222222222222";
  const revisionId = "33333333-3333-4333-8333-333333333333";

  describe("knowledge snapshots", () => {
    it("hashes canonical bytes and embeds every identity in the path", () => {
      const snapshot = createKnowledgeSnapshot({
        institutionId,
        sourceId,
        revisionId,
        markdown: "Baris 1\r\nBaris 2",
      });
      const expected = createHash("sha256").update("Baris 1\nBaris 2").digest("hex");

      expect(snapshot.checksum).toBe(expected);
      expect(snapshot.bytes).toEqual(new TextEncoder().encode("Baris 1\nBaris 2"));
      expect(snapshot.path).toBe(
        [institutionId, sourceId, "revisions", revisionId, expected + ".md"].join("/"),
      );
    });

    it("rejects malformed identifiers and checksums before making a path", () => {
      expect(() => knowledgeRevisionSnapshotPath({
        institutionId: "../tenant",
        sourceId,
        revisionId,
        checksum: "a".repeat(64),
      })).toThrow();
    });
  });
  ```

  Add a fake private-Storage download test whose bytes do not match the revision checksum and assert `downloadVerifiedKnowledgeSnapshot` rejects with safe code `SNAPSHOT_CHECKSUM_MISMATCH`.

- [ ] **Step 3: Run the snapshot tests and confirm the module is missing**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-editing.test.ts
  ```

  Expected: FAIL because `snapshots.ts` and `editing.ts` are absent.

- [ ] **Step 4: Implement canonical snapshot primitives**

  Use Node SHA-256 over Task 1 bytes and a constant private bucket:

  ```ts
  import "server-only";
  import { createHash } from "node:crypto";
  import { sourceIdSchema, knowledgeMarkdownBytes } from "./schema";

  export const KNOWLEDGE_SNAPSHOT_BUCKET = "knowledge-files";

  export type KnowledgeSnapshot = {
    revisionId: string;
    bucket: typeof KNOWLEDGE_SNAPSHOT_BUCKET;
    path: string;
    checksum: string;
    bytes: Uint8Array;
  };

  export function knowledgeRevisionSnapshotPath(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string;
    checksum: string;
  }): string {
    const institutionId = sourceIdSchema.parse(input.institutionId);
    const sourceId = sourceIdSchema.parse(input.sourceId);
    const revisionId = sourceIdSchema.parse(input.revisionId);
    if (!/^[0-9a-f]{64}$/.test(input.checksum)) throw new Error("SNAPSHOT_CHECKSUM_INVALID");
    return [institutionId, sourceId, "revisions", revisionId, input.checksum + ".md"].join("/");
  }

  export function createKnowledgeSnapshot(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string;
    markdown: string;
  }): KnowledgeSnapshot {
    const bytes = knowledgeMarkdownBytes(input.markdown);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    return {
      revisionId: input.revisionId,
      bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      path: knowledgeRevisionSnapshotPath({ ...input, checksum }),
      checksum,
      bytes,
    };
  }
  ```

  `downloadVerifiedKnowledgeSnapshot` must validate that the bucket is private `knowledge-files` or the explicitly supplied backfill source bucket, validate the tenant/source path prefix where applicable, download through a server Storage client, reject more than 20 MiB with `SNAPSHOT_TOO_LARGE`, verify SHA-256, decode UTF-8 with `{ fatal: true }`, normalize newline, and return text. Its thrown errors contain only stable codes.

- [ ] **Step 5: Write failing upload/RPC/cleanup service tests**

  Model the side-effect boundary with injected ports. Define deterministic fixtures and a port builder at the top of the test:

  ```ts
  const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const institutionId = "11111111-1111-4111-8111-111111111111";
  const sourceId = "22222222-2222-4222-8222-222222222222";
  const revisionId = "33333333-3333-4333-8333-333333333333";
  const jobId = "44444444-4444-4444-8444-444444444444";
  const input: SaveKnowledgeSourceInput = {
    actorId,
    institutionId,
    sourceId,
    expectedEditVersion: 7,
    title: "Judul baru",
    markdown: "# Isi baru\n",
  };

  function editingPorts(
    overrides: Partial<KnowledgeEditingPorts> = {},
  ): KnowledgeEditingPorts {
    return {
      assertAccess: async () => undefined,
      upload: async () => undefined,
      save: async () => ({ revision_id: revisionId, edit_version: 8, job_id: jobId }),
      remove: async () => undefined,
      logCleanupFailure: async () => undefined,
      ...overrides,
    };
  }
  ```

  Stub `crypto.randomUUID()` to return `revisionId` for each test, restore it afterward, and add these exact scenarios:

  ```ts
  it("uploads once before calling the save RPC", async () => {
    const calls: string[] = [];
    const result = await saveKnowledgeSourceRevision(input, editingPorts({
      assertAccess: async () => { calls.push("access"); },
      upload: async () => { calls.push("upload"); },
      save: async () => {
        calls.push("rpc");
        return { revision_id: revisionId, edit_version: 8, job_id: jobId };
      },
      remove: async () => { calls.push("remove"); },
      logCleanupFailure: async () => { calls.push("log-cleanup"); },
    }));

    expect(calls).toEqual(["access", "upload", "rpc"]);
    expect(result).toEqual({
      revisionId,
      editVersion: 8,
      jobId,
      status: "indexing",
    });
  });

  it("removes only the just-uploaded object after an RPC conflict", async () => {
    const removed: Array<{ bucket: string; path: string }> = [];
    const expectedPath = createKnowledgeSnapshot({
      institutionId,
      sourceId,
      revisionId,
      markdown: input.markdown,
    }).path;
    const result = await saveKnowledgeSourceRevision(input, editingPorts({
      save: async () => {
        throw Object.assign(new Error("VERSION_CONFLICT:9"), { code: "40001" });
      },
      remove: async (object) => { removed.push(object); },
    }));

    expect(result).toEqual({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 9,
      },
    });
    expect(removed).toEqual([{ bucket: "knowledge-files", path: expectedPath }]);
  });
  ```

  Add cases for title/Markdown validation before upload, Storage upload failure without RPC, generic RPC failure with successful cleanup, cleanup failure logging only `{ code, institutionId, sourceId, revisionId }`, inactive/cross-tenant source rejection, and a repeated unchanged save producing a new UUID/path.

- [ ] **Step 6: Implement the save service and stable error mapping**

  Define the shared access and production save boundaries:

  ```ts
  export type KnowledgeAdminAccessInput = {
    actorId: string;
    institutionId: string;
    sourceId?: string;
    requireActiveSource?: boolean;
  };

  export type KnowledgeAdminAccessResult = {
    supabase: ReturnType<typeof createAdminSupabase>;
    source: {
      id: string;
      institution_id: string;
      is_active: boolean;
      kind: KnowledgeSourceKind;
    } | null;
  };

  export type SaveKnowledgeSourceInput = {
    actorId: string;
    institutionId: string;
    sourceId: string;
    expectedEditVersion: number;
    title: string;
    markdown: string;
  };

  export type KnowledgeEditingPorts = {
    assertAccess(input: { actorId: string; institutionId: string; sourceId: string }): Promise<void>;
    upload(input: {
      bucket: string;
      path: string;
      bytes: Uint8Array;
      contentType: "text/markdown";
      upsert: false;
    }): Promise<void>;
    save(input: {
      actorId: string;
      institutionId: string;
      sourceId: string;
      revisionId: string;
      expectedEditVersion: number;
      title: string;
      bucket: string;
      path: string;
      checksum: string;
    }): Promise<{ revision_id: string; edit_version: number; job_id: string }>;
    remove(input: { bucket: string; path: string }): Promise<void>;
    logCleanupFailure(input: {
      code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED";
      institutionId: string;
      sourceId: string;
      revisionId: string;
    }): Promise<void>;
  };

  export async function uploadThenTransactKnowledgeSnapshot<T>(
    input: {
      institutionId: string;
      sourceId: string;
      snapshot: KnowledgeSnapshot;
      transact(snapshot: KnowledgeSnapshot): Promise<T>;
    },
    ports: Pick<KnowledgeEditingPorts, "upload" | "remove" | "logCleanupFailure">,
  ): Promise<T> {
    await ports.upload({
      bucket: input.snapshot.bucket,
      path: input.snapshot.path,
      bytes: input.snapshot.bytes,
      contentType: "text/markdown",
      upsert: false,
    });
    try {
      return await input.transact(input.snapshot);
    } catch (error) {
      try {
        await ports.remove({
          bucket: input.snapshot.bucket,
          path: input.snapshot.path,
        });
      } catch {
        await ports.logCleanupFailure({
          code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED",
          institutionId: input.institutionId,
          sourceId: input.sourceId,
          revisionId: input.snapshot.revisionId,
        }).catch(() => undefined);
      }
      throw error;
    }
  }
  ```

  `saveKnowledgeSourceRevision` must:

  1. parse IDs, `expectedEditVersion`, title, and Markdown;
  2. authorize actor/source/tenant with the production port;
  3. generate one UUID and snapshot;
  4. call `uploadThenTransactKnowledgeSnapshot` so upload uses `contentType: "text/markdown"` and `upsert: false`;
  5. invoke the Task 3 RPC transaction callback with the same UUID/path/checksum;
  6. return the exact success object at the top level;
  7. compensate the uploaded object after every RPC error;
  8. map SQLSTATE `40001` plus `VERSION_CONFLICT:<number>` to the safe conflict result; and
  9. never interpolate a Storage/RPC error message into the result, log, or audit row.

  Move the existing service query into `assertKnowledgeAdminAccess` in `access.ts`. It repeats the active-profile, active-institution, active-membership, `institution_admin`, source ID, tenant ID, and `is_active` checks even though the action authenticated, and returns the server Supabase client plus the scoped source when requested. The production editing port, detail query, new-source services, signed-original service, and delete service all delegate to this helper rather than duplicating authorization SQL.

- [ ] **Step 7: Write failing authorized detail/status integration tests**

  Seed a source with latest and active revisions plus one job. Assert:

  ```ts
  const detail = await getKnowledgeSourceDetail({ actorId, institutionId, sourceId });
  expect(detail).toMatchObject({
    id: sourceId,
    title: "Judul terbaru",
    contentState: "available",
    markdown: "# Snapshot terbaru\n",
    editVersion: 3,
    latestRevisionId,
    activeRevisionId,
    latestJob: { id: jobId, status: "processing", progress: 60, error: null },
  });

  const status = await getKnowledgeProcessingSnapshot({ actorId, institutionId, sourceId });
  expect(Object.keys(status)).not.toContain("markdown");
  expect(Object.keys(status)).not.toContain("contentState");
  ```

  Add cross-tenant, regular-member, disabled-actor, missing object, checksum mismatch, and legacy row without stored result cases. The last returns `{ contentState: "content_unavailable", markdown: null }`; it must not call any network fetcher.

- [ ] **Step 8: Implement parallel metadata reads and verified content download**

  In `detail.ts`, authorize and load the scoped source first because its pointers determine the remaining reads. Then issue latest revision, active revision, latest job, and parser-review lookups together with `Promise.all`. Every query includes institution and source filters. The latest-job query additionally filters `revision_id = latest_revision_id` and `operation = 'index_revision'`, then orders by creation descending so a later delete job cannot replace editor status. Download only the latest revision payload after that parallel group, verify checksum, and expose bounded job errors:

  ```ts
  function safeJobError(value: unknown): { code: string; message: string } | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const error = value as { code?: unknown };
    return typeof error.code === "string"
      ? { code: error.code.slice(0, 80), message: "Pemrosesan Knowledge gagal." }
      : null;
  }
  ```

  Keep `getKnowledgeProcessingSnapshot` content-free so polling can never overwrite editor title or Markdown. Update demo detail data to use the same complete contract.

- [ ] **Step 9: Expose thin server actions and remove detail-only mutation exports**

  Add:

  ```ts
  export async function saveKnowledgeSourceAction(
    institutionSlug: string,
    input: {
      sourceId: string;
      expectedEditVersion: number;
      title: string;
      markdown: string;
    },
  ): Promise<KnowledgeSaveResult> {
    const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
    const result = await saveKnowledgeSourceRevision({
      ...input,
      actorId: actor.id,
      institutionId: membership.institutionId,
    });
    if (!("error" in result)) {
      revalidatePath(`/workspace/${institutionSlug}/knowledge`);
    }
    return result;
  }
  ```

  Add authenticated detail and status actions that delegate to `detail.ts`. A successful save revalidates the collection only; it must not revalidate the open detail route because the returned React Server Component patch could race local editor state. Delete `reindexSourceAction`, `replaceFileSourceAction`, and `retryIndexAction` plus their service imports. Retain parser review actions only where the pre-approval review route still imports them. Do not expose the service-role client to client components.

- [ ] **Step 10: Remove mutable-source and recursive artifact cleanup paths**

  Delete `retrySourceIndex`, `reindexSource`, `replaceFileSource`, `cleanupSupersededSourceFiles`, the old metadata-only `getKnowledgeSourceDetail`, and post-deactivation `cleanupSourceStorageObjects` invocation. Keep any generic cleanup utility only if another proven caller uses it. `deleteSource` now authorizes and invokes the Task 3 deactivation RPC; Storage retention/purge is documented and operated separately.

- [ ] **Step 11: Run focused unit/integration/security checks**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/access-policy.test.ts tests/unit/knowledge-editing.test.ts tests/unit/knowledge-service.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-inline-editing.test.ts tests/integration/security-boundaries.test.ts
  npm run typecheck
  ```

  Expected: all focused tests PASS; TypeScript exits `0`; test spies prove no Markdown, path, signed URL, or raw dependency message was logged.

- [ ] **Step 12: Commit the server boundary**

  ```bash
  git status --short
  git add systems/platform/web/lib/knowledge/snapshots.ts systems/platform/web/lib/knowledge/access.ts systems/platform/web/lib/knowledge/editing.ts systems/platform/web/lib/knowledge/detail.ts systems/platform/web/lib/knowledge/service.ts systems/platform/web/lib/auth/access.ts "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts" systems/platform/web/tests/unit/access-policy.test.ts systems/platform/web/tests/unit/knowledge-service.test.ts systems/platform/web/tests/unit/knowledge-editing.test.ts systems/platform/web/tests/integration/knowledge-inline-editing.test.ts systems/platform/web/tests/integration/security-boundaries.test.ts
  git commit -m "feat(knowledge): save immutable editable snapshots"
  ```

---

### Task 5: Make the worker snapshot-first and supersession-aware

**Files:**

- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Modify: `systems/platform/web/lib/lightrag/citations.ts`
- Modify: `systems/platform/web/lib/knowledge/retry.ts`
- Modify: `systems/platform/web/tests/contract/knowledge-worker.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-citations.test.ts`
- Modify: `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`

**Interfaces:**

- Consumes: `downloadVerifiedKnowledgeSnapshot`, `is_knowledge_job_latest`, `finalize_superseded_knowledge_job`, and boolean `activate_lightrag_revision`.
- Produces:
  - `SupersededKnowledgeJobError`
  - `indexRevisionForScopes(input): Promise<{ activated: boolean; mappings: MappingSummary[] }>`
  - three worker eligibility checks and idempotent cleanup for stale work
  - legacy-ingestion-only original source fallback

- [ ] **Step 1: Replace the shallow worker contract assertions with behavior tests**

  Define the lifecycle result once:

  ```ts
  export type MappingSummary = {
    id: string;
    workspaceKey: string;
    documentKey: string;
    contentChecksum: string;
    pipelineHash: string;
  };
  ```

  Create `createKnowledgeWorkerHarness()` in the contract test. It returns `{ process, storage, fetchPublicDocument, uploadDocument, rpcCalls }`; `process` accepts a claimed job plus `{ source, revision, snapshotBytes }`. Use fixed UUID fixtures named `indexJob` and `snapshotRevision`, then assert:

  ```ts
  it("indexes the revision snapshot instead of file, text, or URL source fields", async () => {
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: new TextEncoder().encode("# Canonical\n"),
    });

    expect(harness.storage.downloads).toEqual([{
      bucket: "knowledge-files",
      path: snapshotRevision.content_storage_path,
    }]);
    expect(harness.fetchPublicDocument).not.toHaveBeenCalled();
    expect(harness.uploadDocument).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      new TextEncoder().encode("# Canonical\n"),
      expect.any(Object),
      expect.any(String),
      expect.any(AbortSignal),
    );
  });
  ```

  Add cases that:

  - reject checksum mismatch before LightRAG;
  - reject edit/index jobs with incomplete payload instead of falling back;
  - allow a specifically flagged legacy ingestion job to use the old file/text/URL path during staged rollout;
  - check latest eligibility before Storage/LightRAG work;
  - check again after LightRAG reports processed;
  - abort on lease renewal `false`;
  - finalize superseded mappings without calling `fail_knowledge_job`;
  - keep active revision/mapping on newest-job failure; and
  - support `Source.kind = "web"` and nullable `revision_id` only for parse jobs.
  - emit only stable failure codes plus job/source/revision IDs in worker logs, never raw exception messages, Markdown, source URLs, signed URLs, or Storage paths.

- [ ] **Step 2: Add lifecycle tests for guarded return values**

  Update `lightrag-lifecycle.test.ts`:

  ```ts
  const expectedMapping: MappingSummary = {
    id: mappingId,
    workspaceKey,
    documentKey,
    contentChecksum,
    pipelineHash,
  };
  const inputWithActivation = (activated: boolean) => ({
    ...baseInput,
    db: createLifecycleDatabasePort({ activationResult: activated }),
  });

  expect(await indexRevisionForScopes(inputWithActivation(true))).toEqual({
    activated: true,
    mappings: [expectedMapping],
  });

  expect(await indexRevisionForScopes(inputWithActivation(false))).toEqual({
    activated: false,
    mappings: [expectedMapping],
  });
  ```

  Assert `beforeActivate` runs after every document reaches `processed` but before the activation RPC. Assert the checksum saved in every mapping equals the supplied snapshot checksum.

- [ ] **Step 3: Run worker/lifecycle tests and confirm old behavior fails**

  ```bash
  cd systems/platform/web
  npm test -- tests/contract/knowledge-worker.test.ts tests/unit/lightrag-lifecycle.test.ts
  ```

  Expected: FAIL because the worker still reads source/draft/origin paths and lifecycle returns only mappings.

- [ ] **Step 4: Add a typed supersession control path**

  In `retry.ts`, define:

  ```ts
  export class SupersededKnowledgeJobError extends Error {
    readonly code = "JOB_SUPERSEDED";
    readonly retryable = false;

    constructor() {
      super("Knowledge job is no longer activation-eligible.");
      this.name = "SupersededKnowledgeJobError";
    }
  }
  ```

  Replace `safeMessage` with a code-only mapper:

  ```ts
  function safeWorkerFailure(error: unknown): {
    code: string;
    message: string;
    retryable: boolean;
  } {
    const classified = classifyKnowledgeFailure(error);
    return {
      code: classified.code.slice(0, 80),
      message: "Pemrosesan sumber pengetahuan gagal.",
      retryable: classified.retryable,
    };
  }
  ```

  Update failure classification to recognize supersession separately from a real processing failure. After renewal returns false, read the job status without mutating it: for a superseded index job call `finalize_superseded_knowledge_job`; for a superseded parse job simply stop because it has no mapping/revision to clean; otherwise stop and let the normal lease/reclaim path recover it. Do not call `fail_knowledge_job` without a valid lease. Genuine failures while the worker still owns a valid lease continue through `fail_knowledge_job` using `safeWorkerFailure`. Structured logs contain `{ jobId, sourceId, revisionId, code, retryable }` only.

- [ ] **Step 5: Refactor claimed-job validation by operation**

  Make `ClaimedJob.revision_id` nullable and `Source.kind` include `web`. Validate:

  ```ts
  switch (job.operation) {
    case "parse_document":
      if (!job.draft_id) throw new InputFailure("DRAFT_REQUIRED", "Draft tidak tersedia.");
      if (!source.is_active) throw new SupersededKnowledgeJobError();
      break;
    case "index_revision":
      if (!job.revision_id) throw new InputFailure("REVISION_REQUIRED", "Revisi tidak tersedia.");
      if (!source.is_active) throw new SupersededKnowledgeJobError();
      break;
    case "delete_document":
      if (!job.revision_id || !job.mapping_id) {
        throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
      }
      break;
  }
  ```

  Parse/index jobs require an active source; delete jobs deliberately permit an inactive source so deactivation cleanup can finish. Parse jobs load/validate source and draft without requiring a revision. Change parser artifact paths to the immutable draft identity, such as `[institutionId, sourceId, "drafts", draftId, "parser-markdown.md"].join("/")`, so creating a revision is deferred until approval.

- [ ] **Step 6: Make indexing consume only verified revision payload**

  Load revision fields `title_snapshot`, `content_storage_bucket`, `content_storage_path`, `content_checksum`, `superseded_at`, plus source tenant/active/latest pointers. For `index_revision`:

  1. call `is_knowledge_job_latest`;
  2. download and checksum-verify snapshot bytes;
  3. pass `mediaType: "text/markdown"` and those exact bytes/checksum into lifecycle;
  4. pass a `beforeActivate` callback that calls `is_knowledge_job_latest` again;
  5. rely on the activation RPC as the third, atomic guard;
  6. when lifecycle returns `activated: false`, finalize mapping cleanup and throw `SupersededKnowledgeJobError`; and
  7. never invoke `cleanupSupersededSourceFiles`.

  Keep fallback behind an explicit predicate:

  ```ts
  function isLegacyIngestionFallback(job: ClaimedJob, revision: Revision): boolean {
    return job.operation === "index_revision"
      && revision.content_storage_path === null
      && revision.title_snapshot === null;
  }
  ```

  The edit and snapshot-complete ingestion RPCs can never create this all-null payload shape, so only a pre-support compatibility ingestion can satisfy it. Remove the branch after Task 10's observation window shows no pending/processing incomplete revision job.

  Update `CitationMapping.source.kind` to `"file" | "text" | "url" | "web"` and select `revision.title_snapshot`. Project `title: revision.title_snapshot ?? source.title`, so a pending latest title cannot leak into a citation backed by the old active revision. Retain the existing shape: URL citations remain `{ type: "url", url }`, while file/text/web remain `{ type: "file" }`. Add a test where source title is new but the serving revision title is old, followed by a cutover assertion returning the new revision title; add a serving-web case so neither change alters retrieval scope.

- [ ] **Step 7: Return guarded activation results from LightRAG lifecycle**

  Change the end of `indexRevisionForScopes`:

  ```ts
  if (input.beforeActivate) await input.beforeActivate();
  const { data: activated, error: activationError } = await input.db.rpc(
    "activate_lightrag_revision",
    {
      job_id: input.jobId,
      worker_id: input.workerId,
      expected_mapping_ids: mappings.map((mapping) => mapping.id),
    },
  );
  if (activationError) throw activationError;
  return { activated: activated === true, mappings };
  ```

  Generalize the existing rejected-document deletion helper so stale mappings can be scheduled through the database finalizer. Do not directly mark a serving mapping deleted from TypeScript.

- [ ] **Step 8: Verify lease-loss and late-activation races against local Supabase**

  Extend `lightrag-control-plane.test.ts` with barriers:

  1. claim job N;
  2. pause after its fake LightRAG upload;
  3. save N+1;
  4. assert N lease renewal returns false and its `AbortSignal` fires;
  5. release N and assert its mapping becomes deleting/deleted;
  6. process N+1 and assert only N+1 becomes active.

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/contract/knowledge-worker.test.ts tests/unit/lightrag-lifecycle.test.ts tests/unit/lightrag-citations.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/lightrag-control-plane.test.ts
  npm run typecheck
  ```

  Expected: focused unit, contract, and race tests PASS; TypeScript exits `0`.

- [ ] **Step 9: Commit snapshot-first worker behavior**

  ```bash
  git status --short
  git add systems/platform/web/worker/knowledge-worker.ts systems/platform/web/lib/lightrag/lifecycle.ts systems/platform/web/lib/lightrag/citations.ts systems/platform/web/lib/knowledge/retry.ts systems/platform/web/tests/contract/knowledge-worker.test.ts systems/platform/web/tests/unit/lightrag-lifecycle.test.ts systems/platform/web/tests/unit/lightrag-citations.test.ts systems/platform/web/tests/integration/lightrag-control-plane.test.ts
  git commit -m "feat(knowledge): guard snapshot indexing with latest wins"
  ```

---

### Task 6: Backfill legacy revisions from stored results without reprocessing

**Files:**

- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/lib/knowledge/snapshots.ts`
- Create: `systems/platform/web/scripts/backfill-knowledge-revision-snapshots.ts`
- Create: `systems/platform/web/tests/unit/knowledge-snapshots.test.ts`
- Create: `systems/platform/web/tests/integration/knowledge-snapshot-backfill.test.ts`
- Modify: `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql`

**Interfaces:**

- Consumes: Task 3 idempotent backfill RPCs, Task 4 path/hash primitives, `knowledge_parse_drafts.final_markdown_path`, `knowledge_sources.content_text`, and promoted `web_scrape_item_revision.normalized_storage_key`.
- Produces:
  - `resolveLegacyKnowledgeSnapshot(input): Promise<LegacySnapshotResolution>`
  - `runKnowledgeSnapshotBackfill(options, ports): Promise<BackfillSummary>`
  - command modes `inventory`, `apply`, and `verify`
  - per-kind counts `complete`, `unavailable`, `conflict`, and `failed`
  - idempotent latest-pointer finalization without indexing

- [ ] **Step 1: Write failing resolver tests for every legacy source kind**

  Define a side-effect-free resolution union:

  ```ts
  export type LegacySnapshotResolution =
    | {
        state: "stored";
        sourceBucket: "knowledge-files" | "web-scrape-files" | null;
        sourcePath: string | null;
        markdown: string | null;
        revisionId: string;
        title: string;
      }
    | {
        state: "content_unavailable";
        reason: "NO_APPROVED_FILE_RESULT" | "EMPTY_TEXT" | "NO_PROMOTED_WEB_RESULT" | "NO_STORED_URL_RESULT";
      };
  ```

  Add tests proving:

  - file chooses the highest approved draft with non-null `final_markdown_path`;
  - text serializes `content_text` after canonical newline normalization;
  - web chooses only the promoted item revision linked to the source and returns its `normalized_storage_key` from `web-scrape-files`;
  - URL uses an already-stored Markdown result when a complete revision/draft exists;
  - URL without stored Markdown returns `NO_STORED_URL_RESULT`;
  - a source/revision/draft/web row from another institution is rejected; and
  - no resolver port includes or calls parser/fetch/index methods.

- [ ] **Step 2: Run resolver tests and confirm the export is missing**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-snapshots.test.ts
  ```

  Expected: FAIL because `resolveLegacyKnowledgeSnapshot` does not exist.

- [ ] **Step 3: Implement deterministic resolution and destination selection**

  Query all candidate rows with institution/source filters and choose deterministically by revision number then creation time. For a stored result:

  1. download the exact existing Markdown object or encode stored text;
  2. validate UTF-8 and normalize newlines;
  3. reject blank/over-20-MiB data as a recorded failure rather than truncating;
  4. compute SHA-256;
  5. reuse an approved file object only when it already resides under the same tenant/source in `knowledge-files` and its raw bytes equal the canonical normalized bytes;
  6. otherwise upload to `[institution, source, "revisions", revision, checksum + ".md"].join("/")`; and
  7. never read the original file `knowledge_sources.storage_path` as a substitute for parsed Markdown.

  For web, download `normalized_storage_key` from `web-scrape-files`, verify the item revision institution/source relationship, and copy canonical bytes to `knowledge-files`. For an item without any revision, generate a revision UUID in the command and pass it to the backfill RPC.

- [ ] **Step 4: Write failing command integration tests**

  Use local Supabase fixtures for file/text/web/stored-URL/unavailable-URL and assert:

  ```ts
  expect(await runBackfill({ mode: "inventory", institutionId })).toMatchObject({
    total: 5,
    stored: 4,
    contentUnavailable: 1,
  });
  expect(storageUploadsAfterInventory).toHaveLength(0);

  const applied = await runBackfill({ mode: "apply", institutionId });
  expect(applied.failed).toBe(0);
  expect(await countCompleteSnapshots(institutionId)).toBe(4);
  expect(await countPendingIndexJobs(institutionId)).toBe(0);

  const replayed = await runBackfill({ mode: "apply", institutionId });
  expect(replayed.createdObjects).toBe(0);
  expect(replayed.conflicts).toBe(0);
  expect(await readActivePointers(institutionId)).toEqual(activePointersBefore);
  ```

  Spy on `fetch`, parse client creation, and LightRAG client creation and assert none are called. Corrupt one source object and assert `verify` reports its source/revision IDs and safe code but no path/content.

- [ ] **Step 5: Implement the bounded command**

  Parse arguments with no new package:

  ```ts
  type BackfillMode = "inventory" | "apply" | "verify";

  type BackfillOptions = {
    mode: BackfillMode;
    institutionId?: string;
    batchSize: number;
    afterSourceId?: string;
  };

  export type BackfillSummary = {
    total: number;
    stored: number;
    contentUnavailable: number;
    createdObjects: number;
    conflicts: number;
    failed: number;
  };

  export async function runKnowledgeSnapshotBackfill(
    options: BackfillOptions,
    ports: KnowledgeSnapshotBackfillPorts,
  ): Promise<BackfillSummary>

  export function parseBackfillOptions(argv: string[]): BackfillOptions {
    const mode = argv[0] as BackfillMode;
    if (!["inventory", "apply", "verify"].includes(mode)) {
      throw new Error("Usage: backfill:knowledge-snapshots <inventory|apply|verify>");
    }
    return {
      mode,
      institutionId: readFlag(argv, "--institution-id"),
      batchSize: Number(readFlag(argv, "--batch-size") ?? "100"),
      afterSourceId: readFlag(argv, "--after-source-id"),
    };
  }
  ```

  Iterate by `(institution_id, id)` cursor in batches of 100 by default. `inventory` is read-only. `apply` uses `upsert: false`, treats an existing destination as valid only after checksum verification, invokes `backfill_knowledge_revision_snapshot`, then `finalize_knowledge_snapshot_backfill`. `verify` reads every referenced object and compares checksum/tenant prefix. Output one redacted JSON summary plus safe per-item ID/code records; set non-zero exit code for conflicts or failures.

  Add package scripts:

  ```json
  {
    "backfill:knowledge-snapshots": "tsx --env-file-if-exists=.env.local --conditions=react-server scripts/backfill-knowledge-revision-snapshots.ts",
    "backfill:knowledge-snapshots:inventory": "npm run backfill:knowledge-snapshots -- inventory",
    "backfill:knowledge-snapshots:verify": "npm run backfill:knowledge-snapshots -- verify"
  }
  ```

- [ ] **Step 6: Add database idempotency and pointer tests**

  Extend pgTAP to prove the same payload replay returns false/no-op, a differing checksum fails, highest complete revision becomes latest, `edit_version` is at least one, incomplete URL remains with null latest pointer, and active pointers/jobs are untouched.

- [ ] **Step 7: Run unit, integration, and pgTAP verification**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-snapshots.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-snapshot-backfill.test.ts
  cd ../../..
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  ```

  Expected: all tests PASS; integration spies record zero parse/fetch/index calls; second apply creates no object or revision.

- [ ] **Step 8: Commit the backfill command**

  ```bash
  git status --short
  git add systems/platform/web/package.json systems/platform/web/lib/knowledge/snapshots.ts systems/platform/web/scripts/backfill-knowledge-revision-snapshots.ts systems/platform/web/tests/unit/knowledge-snapshots.test.ts systems/platform/web/tests/integration/knowledge-snapshot-backfill.test.ts systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql
  git commit -m "feat(knowledge): backfill stored revision snapshots"
  ```

---

### Task 7: Make every new ingestion path create a complete snapshot revision

**Files:**

- Create: `systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_support.sql`
- Modify: `systems/platform/web/lib/knowledge/batches.ts`
- Modify: `systems/platform/web/lib/knowledge/review.ts`
- Modify: `systems/platform/web/lib/knowledge/extract.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/lib/web-scraping/moderation.ts`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-review.test.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Modify: `systems/platform/web/tests/integration/knowledge-parse-review.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- Modify: `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**

- Consumes: complete snapshot primitives, nullable parse revision linkage, guarded activation, and successful backfill evidence.
- Produces:
  - file parse drafts/jobs without incomplete Knowledge revisions
  - approval RPC that creates the first complete file revision
  - snapshot-complete text and one-time URL ingestion RPCs
  - web promotion from normalized Markdown, never original acquisition bytes
  - no callable incomplete revision/retry entry point
  - `extractedKnowledgeToMarkdown(input: ExtractedKnowledge): string`

- [ ] **Step 1: Add failing file-approval lifecycle tests**

  Update parser review unit/integration tests to assert:

  ```ts
  const draft = await createFileDraft(fileInput);
  expect(draft.revisionId).toBeNull();
  expect(await countSourceRevisions(draft.sourceId)).toBe(0);

  const approved = await approveKnowledgeDraft({
    actorId,
    institutionId,
    sourceId: draft.sourceId,
    draftId: draft.draftId,
    expectedVersion: 2,
    markdown: "# Hasil disetujui\n",
  });

  expect(approved).toMatchObject({ status: "indexing", editVersion: 1 });
  expect(await readRevision(approved.revisionId)).toMatchObject({
    title_snapshot: expect.any(String),
    content_storage_bucket: "knowledge-files",
    content_storage_path: expect.stringContaining("/revisions/" + approved.revisionId + "/"),
    content_checksum: sha256("# Hasil disetujui\n"),
  });
  ```

  Assert approval upload happens before its RPC, conflicts compensate only the new snapshot, duplicate approval returns the same revision/job, and a parser retry/reparse before approval still creates no Knowledge revision.

- [ ] **Step 2: Add failing text, URL, and web ingestion tests**

  Add these expectations:

  ```ts
  expect(await createTextSource(textInput)).toMatchObject({
    sourceId: expect.any(String),
    revisionId: expect.any(String),
    jobId: expect.any(String),
  });
  expect(await readLatestPayload(textSourceId)).toMatchObject({
    content_storage_bucket: "knowledge-files",
    content_checksum: sha256(canonicalText),
  });
  ```

  For `createUrlSource`, fake `fetchPublicDocument` and extraction once at creation, then assert the created revision contains the extracted canonical Markdown snapshot and the worker does not fetch the URL. This is new ingestion only; no existing-source action may call it.

  For web:

  ```ts
  await promoteCandidate(candidateInput, ports, signal);
  expect(ports.getObject).toHaveBeenCalledWith(candidate.normalizedStorageKey);
  expect(ports.getObject).not.toHaveBeenCalledWith(candidate.originalStorageKey);
  expect(ports.putSnapshot).toHaveBeenCalledWith(expect.objectContaining({
    bucket: "knowledge-files",
    bytes: normalizedMarkdownBytes,
    upsert: false,
  }));
  expect(ports.prepare).toHaveBeenCalledWith(expect.objectContaining({
    contentChecksum: candidate.normalizedChecksum,
  }));
  ```

  Assert `completeKeep` runs only when `indexRevisionForScopes` returns `activated: true`; stale activation finalizes supersession and leaves the candidate recoverable.

- [ ] **Step 3: Run focused ingestion tests and observe incomplete legacy behavior**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-review.test.ts tests/unit/knowledge-service.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-parse-review.test.ts tests/integration/web-scrape-control-plane.test.ts
  ```

  Expected: FAIL because current file/text/web functions create revisions without a snapshot and web promotion indexes original bytes.

- [ ] **Step 4: Create the enforcement migration using the CLI**

  ```bash
  npx supabase migration new knowledge_snapshot_ingestion_support --workdir systems/platform/web
  ```

  Expected: one migration ending in `_knowledge_snapshot_ingestion_support.sql`, ordered after lifecycle functions.

- [ ] **Step 5: Redefine file draft and approval functions**

  In the enforcement migration:

  - redefine `create_knowledge_file_draft` to insert source, draft, and `parse_document` job with null `revision_id`; do not insert `knowledge_source_revisions`;
  - redefine parser retry/reparse functions to operate on drafts/parse jobs only while no approved/latest revision exists;
  - redefine approval with this complete payload boundary:

  ```sql
  public.approve_knowledge_parse_draft(
    actor_id uuid,
    target_institution_id uuid,
    source_id uuid,
    draft_id uuid,
    expected_version integer,
    revision_id uuid,
    title_snapshot text,
    content_storage_bucket text,
    content_storage_path text,
    content_checksum text
  ) returns table (
    revision_id uuid,
    edit_version integer,
    job_id uuid,
    status text
  )
  ```

  Lock source then draft; validate actor/tenant/version, complete payload, and destination prefix. For a pre-support draft with non-null `revision_id`, require the supplied ID to match and fill that incomplete revision; for a new nullable-revision draft, insert the supplied revision using the next number. Set both edited/final draft paths and the final checksum to the immutable snapshot, increment draft version once, mark it approved, assign source latest/title/edit version/status, and queue one index job atomically. Duplicate approval with the exact revision/payload returns the prior job; a different revision or payload conflicts.

- [ ] **Step 6: Make approval upload the immutable final snapshot**

  Refactor `approveKnowledgeDraft` to canonicalize the submitted Markdown and read the tenant/source-scoped draft linkage. Use its existing revision ID for a pre-support draft or generate a UUID when the linkage is null, then generate path/checksum and call `uploadThenTransactKnowledgeSnapshot` with the approval RPC as its transaction callback. The RPC uses the submitted `expectedVersion` to freeze that snapshot directly as the edited/final draft state, so approval is one optimistic database transition and an exact replay remains idempotent.

  Keep reset/reparse controls only in `review-workspace.tsx` while the draft is unapproved. Once approved, navigate to the integrated detail page; do not render those controls there.

- [ ] **Step 7: Create snapshot-complete text and URL source functions**

  Add service-role-only SQL functions:

  ```sql
  public.create_knowledge_text_source_with_snapshot(
    actor_id uuid,
    target_institution_id uuid,
    source_id uuid,
    revision_id uuid,
    title_snapshot text,
    original_text text,
    content_storage_bucket text,
    content_storage_path text,
    content_checksum text
  ) returns table (source_id uuid, revision_id uuid, job_id uuid)

  public.create_knowledge_url_source_with_snapshot(
    actor_id uuid,
    target_institution_id uuid,
    source_id uuid,
    revision_id uuid,
    title_snapshot text,
    source_url text,
    content_storage_bucket text,
    content_storage_path text,
    content_checksum text
  ) returns table (source_id uuid, revision_id uuid, job_id uuid)
  ```

  Both functions validate active admin and complete payload, insert a new source and revision with `latest_revision_id = revision_id`, `edit_version = 1`, and queue one index job. The URL service may run the existing SSRF-safe `fetchPublicDocument` plus existing extraction exactly once before this transaction; failures create neither source nor revision, and an uploaded orphan is compensated. Editing or retrying that URL later always uses its snapshot.

  Serialize the existing extraction result deterministically:

  ```ts
  export function extractedKnowledgeToMarkdown(input: ExtractedKnowledge): string {
    const sections = input.sections
      .map((section) => [
        section.heading ? "## " + section.heading.trim() : "",
        section.text.trim(),
      ].filter(Boolean).join("\n\n"))
      .filter(Boolean);
    return ["# " + input.title.trim(), ...sections].join("\n\n") + "\n";
  }
  ```

  Pass the serialized value through `knowledgeEditSchema` before snapshot creation. This is permitted only for a newly submitted URL; no detail save, retry, backfill, or worker snapshot path imports `fetchPublicDocument`.

- [ ] **Step 8: Promote web normalized Markdown as the complete revision payload**

  Extend `ModerationPorts` so it reads the candidate's normalized object/checksum, writes one immutable `knowledge-files` snapshot, and supplies revision UUID/title/bucket/path/checksum to `prepare_web_scrape_promotion`. Redefine that SQL function to create or reuse the Knowledge source, create a complete latest revision, increment `edit_version`, and lease an index job only after payload validation.

  Change `indexRevision` return type to:

  ```ts
  Promise<{
    activated: boolean;
    mappings: Array<{
      id: string;
      workspaceKey: string;
      documentKey: string;
      contentChecksum: string;
      pipelineHash: string;
    }>;
  }>
  ```

  Index the same normalized bytes that were uploaded and checksum-verified. If activation is false, skip `completeKeep`; invoke snapshot compensation only if SQL preparation failed before referencing the object. Once a revision exists, retain its snapshot even if superseded or indexing fails.

- [ ] **Step 9: Remove every production caller of incomplete revision entry points**

  Search first:

  ```bash
  rg -n "create_knowledge_revision|reindex_knowledge_source|retry_knowledge_source|retry_knowledge_index|queueSourceIndex|retryKnowledgeIndex" systems/platform/web --glob '!supabase/migrations/**' --glob '!lib/supabase/database.types.ts' --glob '!tests/**'
  ```

  Migrate every legitimate application caller to the complete functions above and assert the search has no production match. In this support migration, revoke old functions from `PUBLIC`, `anon`, and `authenticated`, but retain narrowly documented `service_role` compatibility for Release A rollback. Make parser review mutations service-role-only as well; their action and `access.ts` service checks remain the actor boundary. Add explicit service-role grants for the new functions. Task 10 removes the compatibility grants/functions after observation. Do not make payload columns table-wide non-null because historical `content_unavailable` rows remain valid.

- [ ] **Step 10: Add snapshot-support pgTAP assertions**

  Assert every new text/file-approved/web/URL revision has all four payload fields, only parse jobs have null revision, old functions are unavailable to browser roles, a regular member cannot invoke ingestion, and a cross-tenant bucket/path is rejected. Also assert an already-backfilled incomplete URL row remains readable at the database level.

- [ ] **Step 11: Reset, test all ingestion paths, and regenerate types**

  ```bash
  npx supabase db reset --local --workdir systems/platform/web
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  cd systems/platform/web
  npm test -- tests/unit/knowledge-review.test.ts tests/unit/knowledge-service.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-parse-review.test.ts tests/integration/web-scrape-control-plane.test.ts
  cd ../../..
  npx supabase gen types --local --lang typescript --schema public --workdir systems/platform/web > /tmp/knowledge-inline-database.types.ts
  cp /tmp/knowledge-inline-database.types.ts systems/platform/web/lib/supabase/database.types.ts
  cd systems/platform/web
  npm run typecheck
  ```

  Expected: pgTAP and all ingestion suites PASS; generated types contain only snapshot-complete creation RPCs used by application code; typecheck exits `0`.

- [ ] **Step 12: Commit ingestion enforcement**

  ```bash
  git status --short
  git add systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_support.sql systems/platform/web/lib/knowledge/batches.ts systems/platform/web/lib/knowledge/review.ts systems/platform/web/lib/knowledge/extract.ts systems/platform/web/lib/knowledge/service.ts systems/platform/web/lib/web-scraping/moderation.ts systems/platform/web/worker/knowledge-worker.ts systems/platform/web/tests/unit/knowledge-review.test.ts systems/platform/web/tests/unit/knowledge-service.test.ts systems/platform/web/tests/integration/knowledge-parse-review.test.ts systems/platform/web/tests/integration/web-scrape-control-plane.test.ts systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql systems/platform/web/lib/supabase/database.types.ts
  git commit -m "feat(knowledge): require snapshots for new ingestion"
  ```

---

### Task 8: Build the safe Markdown preview and asynchronous editor

**Files:**

- Create: `systems/platform/web/components/knowledge/markdown-preview.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-editor.tsx`
- Modify: `systems/platform/web/components/knowledge/review-workspace.tsx`
- Create: `systems/platform/web/tests/components/markdown-preview.test.tsx`
- Create: `systems/platform/web/tests/components/knowledge-editor.test.tsx`
- Modify: `systems/platform/web/tests/components/review-workspace.test.tsx`

**Interfaces:**

- Consumes: Task 1 reducer/state/save snapshot and existing shadcn/Base UI controls.
- Produces:
  - `MarkdownPreview({ markdown, className })`
  - `KnowledgeEditor` controlled by `KnowledgeEditorState`
  - accessible tabs, errors, exact status copy, reset, save, conflict actions, and request-safe typing

- [ ] **Step 1: Write failing inert-preview tests**

  Render hostile Markdown:

  ```tsx
  render(
    <MarkdownPreview
      markdown={[
        "# Aman",
        "<script>window.pwned = true</script>",
        "<img src=x onerror=alert(1)>",
        "[buruk](javascript:alert(1))",
        "[baik](https://example.go.id/dokumen)",
      ].join("\n")}
    />,
  );

  expect(screen.getByRole("heading", { name: "Aman" })).toBeVisible();
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText("buruk").closest("a")).toBeNull();
  expect(screen.getByRole("link", { name: "baik" })).toHaveAttribute(
    "href",
    "https://example.go.id/dokumen",
  );
  ```

  Add cases for mixed-case JavaScript/data/vbscript schemes, event attributes, iframe/form/style/HTML blocks, same-page anchors, and safe relative links.

- [ ] **Step 2: Run the preview test and confirm the component is absent**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/markdown-preview.test.tsx
  ```

  Expected: FAIL because `MarkdownPreview` does not exist.

- [ ] **Step 3: Implement one renderer and migrate parser review**

  Use `react-markdown` without `rehypeRaw`, with `skipHtml`, `remarkGfm`, an allowlist that omits active/media tags, and a closed URL transform:

  ```tsx
  const allowedElements = [
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "a", "blockquote",
    "ul", "ol", "li", "strong", "em", "del", "hr", "br", "pre", "code",
    "table", "thead", "tbody", "tr", "th", "td",
  ];

  export function safeMarkdownUrl(value: string): string {
    if (value.startsWith("#") || value.startsWith("/")) return value;
    try {
      const parsed = new URL(value);
      return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? value : "";
    } catch {
      return "";
    }
  }

  export function MarkdownPreview({ markdown, className }: {
    markdown: string;
    className?: string;
  }) {
    return (
      <div className={cn("prose max-w-none dark:prose-invert", className)}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          unwrapDisallowed
          allowedElements={allowedElements}
          urlTransform={safeMarkdownUrl}
          components={{
            a: ({ href, children }) =>
              href
                ? <a href={href} rel="noreferrer noopener">{children}</a>
                : <>{children}</>,
          }}
        >
          {markdown}
        </ReactMarkdown>
      </div>
    );
  }
  ```

  Replace the renderer inside `review-workspace.tsx` with this component and keep all pre-approval behavior intact.

- [ ] **Step 4: Write failing editor interaction and accessibility tests**

  Cover exact labels/copy and asynchronous updates:

  ```tsx
  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  it("keeps fields editable and preserves typing while save resolves", async () => {
    const deferred = createDeferred<KnowledgeSaveResult>();
    renderEditor({ onSave: () => deferred.promise });
    const markdown = screen.getByLabelText("Markdown Knowledge");

    await userEvent.clear(markdown);
    await userEvent.type(markdown, "Konten terkirim");
    await userEvent.click(screen.getByRole("button", { name: "Simpan & indeks ulang" }));
    expect(screen.getByRole("button", { name: "Menyimpan..." })).toBeDisabled();
    expect(markdown).toBeEnabled();

    await userEvent.type(markdown, " dan ketikan baru");
    deferred.resolve({ revisionId, editVersion: 2, jobId, status: "indexing" });
    expect(await screen.findByDisplayValue("Konten terkirim dan ketikan baru")).toBeVisible();
    expect(screen.getByText("Belum disimpan")).toBeVisible();
  });
  ```

  Add tests for:

  - initial title/Markdown;
  - exact `Batalkan perubahan` and `Simpan & indeks ulang` action labels;
  - keyboard-operable `Editor Markdown` and `Pratinjau` tabs;
  - deferred preview content;
  - title 2–200 and Markdown/20-MiB errors linked through `aria-describedby`;
  - `role="status"` for saving/index progress and `role="alert"` for errors/conflict;
  - reset to current server baseline;
  - unchanged save enabled when latest job failed;
  - fields enabled during indexing;
  - conflict keeps the local draft and renders `Muat versi terbaru` and `Timpa dengan perubahan saya`; and
  - successful response clears dirty only if no post-request edit occurred.

- [ ] **Step 5: Implement the editor as a presentational client component**

  Use this prop boundary:

  ```ts
  export type KnowledgeEditorProps = {
    state: KnowledgeEditorState;
    latestJob: KnowledgeJobSummary | null;
    latestRevision: KnowledgeRevisionSummary | null;
    onTitleChange(value: string): void;
    onMarkdownChange(value: string): void;
    onReset(): void;
    onSave(): void;
    onLoadLatest(): void;
    onOverwrite(): void;
  };
  ```

  Derive `dirty` with `isKnowledgeEditorDirty(state)` and use:

  ```tsx
  const deferredMarkdown = useDeferredValue(state.draftMarkdown);
  const mayRetryUnchanged = latestJob?.status === "failed";
  const saveDisabled =
    state.saveState === "saving"
    || (!dirty && !mayRetryUnchanged)
    || titleError !== null
    || markdownError !== null;
  ```

  Only the save button shows pending/disabled during the request. Do not bind field `disabled` to save or indexing state. Render exact Indonesian copy from Global Constraints and use revision number, not UUID, in `Mengindeks versi N`.

- [ ] **Step 6: Run preview/editor/review tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/markdown-preview.test.tsx tests/components/knowledge-editor.test.tsx tests/components/review-workspace.test.tsx
  npm run typecheck
  ```

  Expected: all component tests PASS and TypeScript exits `0`; parser review regressions remain green.

- [ ] **Step 7: Commit reusable preview and editor UI**

  ```bash
  git status --short
  git add systems/platform/web/components/knowledge/markdown-preview.tsx systems/platform/web/components/knowledge/knowledge-editor.tsx systems/platform/web/components/knowledge/review-workspace.tsx systems/platform/web/tests/components/markdown-preview.test.tsx systems/platform/web/tests/components/knowledge-editor.test.tsx systems/platform/web/tests/components/review-workspace.test.tsx
  git commit -m "feat(knowledge): add safe inline markdown editor"
  ```

---

### Task 9: Integrate the detail workspace, polling, conflict recovery, and deletion

**Files:**

- Create: `systems/platform/web/components/knowledge/knowledge-source-detail.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-metadata-panel.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-processing-status.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-danger-zone.tsx`
- Modify: `systems/platform/web/hooks/use-unsaved-changes.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Modify: `systems/platform/web/components/knowledge/knowledge-collection.tsx`
- Modify: `systems/platform/web/lib/knowledge/queries.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`
- Delete: `systems/platform/web/components/knowledge/source-detail.tsx`
- Delete: `systems/platform/web/tests/components/source-detail.test.tsx`
- Create: `systems/platform/web/tests/components/knowledge-source-detail.test.tsx`
- Modify: `systems/platform/web/tests/integration/storage.test.ts`

**Interfaces:**

- Consumes: Tasks 4 and 8 actions/components and `useUnsavedChanges`.
- Produces: complete responsive `KnowledgeSourceDetail`, content-unavailable state, status-only polling, explicit conflict choices, authorized original access, and isolated danger zone.

- [ ] **Step 1: Write failing shell behavior tests**

  Render a complete detail and assert:

  ```tsx
  expect(screen.getByRole("textbox", { name: "Judul Knowledge" })).toHaveValue("Judul awal");
  expect(screen.getByRole("textbox", { name: "Markdown Knowledge" })).toHaveValue("# Isi awal");
  expect(screen.getByText("File")).toBeVisible();
  expect(screen.getByText("Versi terlihat: 3")).toBeVisible();
  expect(screen.getByText("Versi melayani Gov-Agent: 2")).toBeVisible();
  expect(screen.queryByText("Ganti file")).toBeNull();
  expect(screen.queryByText("Parsing ulang")).toBeNull();
  expect(screen.queryByText("Reset ke hasil parser")).toBeNull();
  expect(screen.queryByRole("button", { name: "Indeks ulang" })).toBeNull();
  ```

  Add tests for desktop metadata aside/mobile flow order, status-only poll merging, polling stop at ready/failed/superseded, no content overwrite, beforeunload/internal-link warning only while dirty, content-unavailable guidance, read-only stored legacy URL preview, original link only for an authorized file, and delete confirmation separate from save actions.

- [ ] **Step 2: Write failing conflict-recovery tests**

  Simulate a version conflict and verify the local draft remains. Then:

  ```tsx
  await userEvent.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
  expect(await screen.findByDisplayValue("Konten dari server")).toBeVisible();
  expect(screen.queryByText("Konten berubah di sesi lain")).toBeNull();
  ```

  In a second test, choose overwrite, confirm in the dialog, and assert the same local title/Markdown are sent with `expectedEditVersion` from the conflict response. A subsequent conflict must require another confirmation; never automatically loop.

- [ ] **Step 3: Run shell tests and confirm focused components are absent**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/knowledge-source-detail.test.tsx
  ```

  Expected: FAIL because the integrated detail shell and focused panels do not exist.

- [ ] **Step 4: Implement the client orchestration with functional updates**

  Initialize reducer state exactly once from server detail. Keep `latestJobState` and `latestRevision` as separate shell state initialized from the matching detail fields; do not copy them into the editor reducer. On save:

  ```ts
  const sent = captureKnowledgeSave(state);
  dispatch({ type: "saveStarted" });
  const result = await saveAction({
    sourceId: detail.id,
    expectedEditVersion: sent.expectedEditVersion,
    title: sent.title,
    markdown: sent.markdown,
  });
  if ("error" in result) {
    dispatch({
      type: result.error.code === "VERSION_CONFLICT" ? "saveConflicted" : "saveFailed",
      error: result.error,
    });
    return;
  }
  dispatch({ type: "saveSucceeded", sent, result });
  ```

  On success, optimistically replace `latestJobState` with `{ id: result.jobId, status: "pending", progress: 0, error: null }` and replace `latestRevision` with `{ id: result.revisionId, revisionNumber: previous.revisionNumber + 1, status: "indexing", createdAt: new Date().toISOString(), supersededAt: null }`. OCC guarantees that increment for a successful save; the next status read replaces the optimistic timestamps/status with authoritative data. This permits immediate `Mengindeks versi N` copy without extending the exact action response.

  Store latest job/revision status separately from editor content. While status is pending/processing or source is indexing, call `getKnowledgeProcessingAction`, merge it in `startTransition`, and schedule the next two-second timeout only after that request settles so polls never overlap. Stop timers on unmount and terminal status. Never call `router.refresh()` as the polling mechanism because a refreshed server payload can overwrite local draft state.

- [ ] **Step 5: Implement explicit load-latest and overwrite**

  `Muat versi terbaru` calls the authenticated full-detail action, verifies source ID, then dispatches `loadLatest` with title/Markdown/edit version and clears conflict. `Timpa dengan perubahan saya` opens an alert dialog; after confirmation it captures the unchanged local draft and sends the conflict's `currentEditVersion`. Both operations preserve local content until their requested action succeeds.

- [ ] **Step 6: Wire unsaved-navigation protection**

  Extend `useUnsavedChanges` with an optional message while keeping current defaults:

  ```ts
  export function useUnsavedChanges(
    dirty: boolean,
    message = "Perubahan belum disimpan. Tinggalkan halaman?",
  ): void
  ```

  The detail shell calls it with derived dirty state. The hook handles `beforeunload` and same-origin internal anchors, ignores modified clicks/downloads/new tabs, and removes listeners on cleanup. Dirty becomes false after save only when current draft equals the sent snapshot baseline.

- [ ] **Step 7: Implement focused metadata, processing, and danger panels**

  - `KnowledgeMetadataPanel` displays kind, MIME type, bytes, immutable source URL/original link, updated time, and IDs as read-only definition-list values.
  - `KnowledgeProcessingStatus` derives exact copy from latest job/source status and shows latest revision number separately from active revision number.
  - `KnowledgeDangerZone` contains only `Hapus item`, confirmation copy explaining immediate deactivation, and delete action. After success, navigate to `/workspace/<slug>/knowledge`.
  - A legacy `url` detail with stored Markdown renders `MarkdownPreview` read-only because the approved editable kinds are exactly file/text/web; its source URL remains read-only. New URL ingestion still creates a complete snapshot and a distinct item for lifecycle compatibility.
  - A detail with `contentState: "content_unavailable"` and `reviewAvailable: true` renders only the existing `Tinjau hasil parser` link for the initial unapproved upload workflow. When `reviewAvailable: false`, it explains that stored Markdown is unavailable and the operator may delete the item or create a new one. Neither branch renders an empty editor or detail-route reparse control.

- [ ] **Step 8: Integrate the authenticated server page**

  In the route page:

  ```tsx
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const detail = await getKnowledgeSourceDetail({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId,
  });

  return (
    <KnowledgeSourceDetail
      institutionSlug={institutionSlug}
      detail={detail}
      saveAction={saveKnowledgeSourceAction.bind(null, institutionSlug)}
      detailAction={getKnowledgeSourceDetailAction.bind(null, institutionSlug)}
      statusAction={getKnowledgeProcessingAction.bind(null, institutionSlug)}
      deleteAction={deleteSourceAction.bind(null, institutionSlug)}
    />
  );
  ```

  Resolve the route's existing async `params` shape rather than assuming synchronous params. Remove `SourceDetail` and its old metadata-only description after all imports move.

- [ ] **Step 9: Secure original artifact access before any admin-client query**

  Update `original/route.ts` to call `requireInstitutionAdmin(institutionSlug)` first, then query source with actor institution and source filters. For private binary originals, create a 60-second signed URL only after authorization. For stored HTML derivatives, sanitize with `sanitizeKnowledgeHtml`, return `Content-Security-Policy: default-src 'none'; style-src 'none'; img-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, and `Content-Disposition: inline`. Never return or log the signed URL.

  Extend storage integration tests so cross-tenant/admin-member access fails before `createSignedUrl`, valid admin URL lifetime is `60`, and raw private objects remain unreadable through the public client.

- [ ] **Step 10: Update collection filters and status rendering**

  Add `web` to kind options/labels and new enum handling without offering `superseded` as a normal source filter. The source status mirrors its latest revision, so list rows show `indexing`, `ready`, or `index_failed`; a superseded job is visible only in detail history/status context. Keep legacy URL label where existing rows may appear.

- [ ] **Step 11: Run component, storage, query, and type checks**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/knowledge-source-detail.test.tsx tests/components/knowledge-editor.test.tsx tests/unit/knowledge-queries.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/storage.test.ts tests/integration/knowledge-inline-editing.test.ts
  npm run typecheck
  npm run lint
  ```

  Expected: all tests PASS, lint/typecheck exit `0`, and a text search finds no detail mutation controls:

  ```bash
  rg -n "Ganti file|Indeks ulang|replaceFileSourceAction|reindexSourceAction|retryIndexAction" "app/(management)/workspace/[institutionSlug]/knowledge" components/knowledge
  ```

  Expected search result: no match outside assertions that verify absence.

- [ ] **Step 12: Commit the integrated detail workspace**

  ```bash
  git status --short
  git add systems/platform/web/components/knowledge/knowledge-source-detail.tsx systems/platform/web/components/knowledge/knowledge-metadata-panel.tsx systems/platform/web/components/knowledge/knowledge-processing-status.tsx systems/platform/web/components/knowledge/knowledge-danger-zone.tsx systems/platform/web/hooks/use-unsaved-changes.ts "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx" "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts" "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts" "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx" systems/platform/web/components/knowledge/knowledge-collection.tsx systems/platform/web/lib/knowledge/queries.ts systems/platform/web/tests/components/knowledge-source-detail.test.tsx systems/platform/web/tests/integration/storage.test.ts systems/platform/web/components/knowledge/source-detail.tsx systems/platform/web/tests/components/source-detail.test.tsx
  git commit -m "feat(knowledge): integrate editable source detail workspace"
  ```

---

### Task 10: Prove the complete lifecycle and execute the staged rollout gates

**Files:**

- Create: `systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_enforcement.sql`
- Create: `systems/platform/web/tests/e2e/knowledge-inline-editing.spec.ts`
- Modify: `systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `systems/platform/web/tests/integration/knowledge-inline-editing.test.ts`
- Modify: `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`
- Create: `docs/operations/knowledge-inline-editing.md`
- Create: `docs/quality/knowledge-inline-editing-acceptance.md`
- Modify: `systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**

- Consumes: all prior tasks plus local Supabase, the platform worker, the fake/controlled LightRAG test adapter, and existing authenticated E2E fixtures.
- Produces: browser-level acceptance evidence, a final database enforcement gate, rollout/rollback procedure, and a complete quality matrix.

- [ ] **Step 1: Add deterministic lifecycle controls to the E2E fixture**

  Extend the existing platform fixture with test-only helpers that seed complete snapshots and control a fake LightRAG document:

  ```ts
  type KnowledgeLifecycleControl = {
    seedEditableSource(
      kind: "file" | "text" | "web",
      title: string,
      markdown: string,
    ): Promise<{ sourceId: string; detailUrl: string }>;
    pauseIndex(jobId: string): Promise<void>;
    completeIndex(jobId: string): Promise<void>;
    completeLatestIndex(sourceId: string): Promise<void>;
    failIndex(jobId: string, code: string): Promise<void>;
    readPointers(sourceId: string): Promise<{
      latestRevisionId: string | null;
      activeRevisionId: string | null;
    }>;
    readServingText(sourceId: string): Promise<string | null>;
  };
  ```

  These helpers operate only when the E2E test profile is enabled, use service credentials inside the Node fixture, and expose no route in a production build.

- [ ] **Step 2: Write the file/text/web browser journeys**

  In `knowledge-inline-editing.spec.ts`, create a table-driven journey:

  ```ts
  for (const source of [
    { kind: "file", title: "Dokumen File" },
    { kind: "text", title: "Dokumen Teks" },
    { kind: "web", title: "Dokumen Web" },
  ] as const) {
    test(`${source.kind} can be opened, edited, saved, and activated`, async ({ page, knowledge }) => {
      const seeded = await knowledge.seedEditableSource(source.kind, source.title, "# Versi lama\n");
      await page.goto(seeded.detailUrl);

      await expect(page.getByLabel("Judul Knowledge")).toHaveValue(source.title);
      await expect(page.getByLabel("Markdown Knowledge")).toHaveValue("# Versi lama\n");
      await page.getByLabel("Markdown Knowledge").fill("# Versi terbaru\n");
      await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();

      await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
      await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Versi lama\n");
      await knowledge.completeLatestIndex(seeded.sourceId);
      await expect(page.getByText("Siap")).toBeVisible();
      await expect.poll(() => knowledge.readServingText(seeded.sourceId)).toBe("# Versi terbaru\n");
    });
  }
  ```

  The file journey enters through upload/review approval once, then edits only from detail. The web fixture must be created through a promoted normalized candidate, not a direct source insert, so promotion remains covered.

- [ ] **Step 3: Add concurrency, failure/retry, and delete browser journeys**

  Add explicit tests:

  - open the same source in two browser contexts, save A, save stale B, assert `Konten berubah di sesi lain`, preserve B draft, exercise both conflict choices;
  - pause revision N indexing, save N+1, assert N never activates and N+1 does;
  - ask Gov-Agent for a seeded unique fact while new indexing is paused and assert it answers from the old revision, then complete cutover and assert the same query answers from the new revision;
  - fail the latest job, assert `Gagal indeks — simpan lagi untuk mencoba kembali`, save unchanged, and assert a new revision/job activates;
  - type while the save promise is delayed and assert post-request typing remains plus `Belum disimpan`;
  - attempt internal navigation while dirty and assert warning, cancel and retain content, save and then navigate without warning;
  - delete during indexing and assert source disappears from active collection, job cannot activate, and prior serving mapping is removed asynchronously; and
  - upload a new source with the same title and assert it has a different source ID and did not change the old source's original or revision pointers.

- [ ] **Step 4: Add UI absence and accessibility assertions**

  Assert detail has no replacement/reparse/reset/manual-index controls; title, Markdown, tabs, save/reset, status region, conflict alert, and delete dialog are keyboard reachable; form errors are associated with fields; live regions announce save/failure; and responsive mobile order places metadata after editor. Do not add an accessibility dependency—use the repository's current management accessibility harness and Playwright role/label assertions.

- [ ] **Step 5: Run browser journeys against the controlled stack**

  Start local Supabase, the test adapter, Next.js, and the Knowledge worker using existing E2E orchestration. Then run:

  ```bash
  cd systems/platform/web
  npm run test:e2e -- tests/e2e/knowledge-inline-editing.spec.ts tests/e2e/knowledge-upload-review.spec.ts
  npm run test:acceptance -- tests/acceptance/lightrag-gov-agent.test.ts
  ```

  Expected: file/text/web, conflict, N+1, failure/retry, dirty navigation, delete, immutable upload, and accessibility journeys PASS without a real external URL fetch.

- [ ] **Step 6: Write the operations runbook before final enforcement**

  `docs/operations/knowledge-inline-editing.md` must contain these executable release gates:

  1. **Preflight:** record current migration list, worker/app versions, counts by source kind/status, pending/processing jobs, incomplete payloads, latest/active mismatches, and private bucket policies; redact project reference and secrets.
  2. **Release A:** deploy Tasks 1–6 additive schema/lifecycle and the snapshot-aware worker while old ingestion remains callable; verify old serving mappings and parse jobs.
  3. **Inventory:** run `npm run backfill:knowledge-snapshots:inventory -- --batch-size 100`, review stored/unavailable/conflict counts per tenant.
  4. **Backfill:** run apply per institution in batches, then `npm run backfill:knowledge-snapshots:verify`; require zero conflicts/failures and reconcile `content_unavailable` IDs.
  5. **Release B:** deploy Task 7 snapshot-complete ingestion support and Tasks 8–9 UI; verify every new revision payload and the four audit actions.
  6. **Smoke:** file/text/web open/save, concurrent save, failure/unchanged retry, delete-during-index, original access, and Gov-Agent old-to-new cutover.
  7. **Enforcement:** apply the final migration from Step 8 only after application searches and production metrics show no incomplete-RPC caller.
  8. **Observation:** monitor superseded-job rate, lease loss, orphan cleanup codes, index latency/failure, latest-active lag, and mapping deletion backlog through at least one maximum job retry/lease window.
  9. **Legacy fallback removal:** after no pending/processing incomplete revision job remains, remove `isLegacyIngestionFallback` in a follow-up change.

  Include read-only SQL for each count. Use `(institution_id, source_id)` filters in drill-down queries and never select Markdown, Storage paths, source URLs, or raw errors into evidence.

- [ ] **Step 7: Define rollback without data loss**

  Document:

  - before final enforcement, roll back UI/app first while leaving additive columns/snapshots/RPCs in place; keep the snapshot-aware worker because it handles both old and new jobs;
  - never reverse `latest_revision_id`, `edit_version`, snapshots, audit, enum labels, or backfill data;
  - if new saves must be stopped, disable the action at the application deployment boundary rather than deleting latest revisions;
  - after final enforcement or creation of nullable-revision parse jobs, do not deploy the old worker/app; roll forward with the snapshot-aware build;
  - a failed new index needs no active-pointer repair because the old mapping stays serving;
  - if backfill verification fails, stop before UI/enforcement, retain unreferenced uploads for orphan review, correct the specific source, and replay idempotently.

- [ ] **Step 8: Create and test the final enforcement migration**

  Add a migration-contract test and pgTAP assertions first, then create the migration:

  ```bash
  npx supabase migration new knowledge_snapshot_ingestion_enforcement --workdir systems/platform/web
  ```

  The migration must:

  - drop `reindex_knowledge_source(uuid, uuid, uuid)` before `create_knowledge_revision(uuid, uuid, uuid)`, then drop `retry_knowledge_source(uuid, uuid, uuid)` and `retry_knowledge_index(uuid, uuid)` without `cascade`;
  - reject incomplete payloads in every remaining creation/approval/promotion function;
  - preserve nullable columns and historical `content_unavailable` rows;
  - explicitly grant new complete functions only to `service_role`;
  - retain authenticated RLS reads only for authorized tenant members where the existing UI needs them; and
  - remain replayable during local reset without requiring a deployment-only session setting.

  Before applying the migration, execute and archive this read-only gate with the recorded Release B timestamp:

  ```sql
  select count(*) as incomplete_post_release_b
  from public.knowledge_source_revisions
  where created_at >= :'release_b_cutoff'::timestamptz
    and (
      title_snapshot is null
      or content_storage_bucket is null
      or content_storage_path is null
      or content_checksum is null
    );
  ```

  Bind `release_b_cutoff` to the exact ISO-8601 timestamp recorded by the Release B evidence, through the secret-managed read-only SQL runner. Expected result is `0`; any non-zero result blocks the migration and triggers source-by-source investigation.

- [ ] **Step 9: Reset and prove the final database surface**

  ```bash
  npx supabase db reset --local --workdir systems/platform/web
  npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir systems/platform/web
  cd systems/platform/web
  npm test -- tests/unit/knowledge-job-lifecycle-migration.test.ts
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-inline-editing.test.ts tests/integration/knowledge-snapshot-backfill.test.ts
  ```

  Expected: reset and pgTAP PASS; incomplete legacy functions are absent/unexecutable; historical unavailable rows remain; all current application ingestion produces complete payloads.

- [ ] **Step 10: Regenerate final types and prove no retired caller remains**

  ```bash
  npx supabase gen types --local --lang typescript --schema public --workdir systems/platform/web > /tmp/knowledge-inline-database.types.ts
  cp /tmp/knowledge-inline-database.types.ts systems/platform/web/lib/supabase/database.types.ts
  rg -n "create_knowledge_revision|reindex_knowledge_source|retry_knowledge_source|retry_knowledge_index|replaceFileSource(Action)?|reindexSource(Action)?" "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge" systems/platform/web/lib/knowledge --glob '!tests/**'
  ```

  Expected: generated types omit retired functions and the search returns no production caller.

- [ ] **Step 11: Write the acceptance evidence matrix**

  In `docs/quality/knowledge-inline-editing-acceptance.md`, make one row for each of the twelve approved acceptance criteria, with columns:

  ```markdown
  | Criterion | Automated evidence | Manual evidence | Result |
  |---|---|---|---|
  | File/text/web stored Markdown opens | E2E test names | URLs and redacted screenshot IDs | Pending until run |
  ```

  Also record:

  - migration filenames/checksums and local pgTAP result;
  - backfill inventory/apply/verify counts per kind, with IDs only for exceptions;
  - unit/component/integration/E2E command and exit result;
  - latest-versus-active pointer observations during paused/failing indexing;
  - audit action counts and metadata-key allowlist;
  - explicit confirmation that no parser/fetch/index call occurred during backfill; and
  - confirmation that evidence captured no Markdown, URL, object path, signed URL, token, or credential.

- [ ] **Step 12: Run the complete verification suite**

  From a clean local database and controlled test services:

  ```bash
  npx supabase db reset --local --workdir systems/platform/web
  npx supabase test db --local --workdir systems/platform/web
  cd systems/platform/web
  npm test
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
  npm run test:acceptance
  npm run test:e2e -- tests/e2e/knowledge-inline-editing.spec.ts tests/e2e/knowledge-upload-review.spec.ts
  npm run lint
  npm run typecheck
  npm run build
  ```

  Expected: every command exits `0`. Record exact non-secret versions, command results, test counts, and any approved unavailable legacy IDs in the acceptance document.

- [ ] **Step 13: Inspect the final diff and commit rollout assets**

  ```bash
  git status --short
  git diff --check
  git diff --stat
  git diff -- systems/platform/web/supabase/migrations systems/platform/web/lib/knowledge systems/platform/web/worker systems/platform/web/components/knowledge "systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge" docs/operations/knowledge-inline-editing.md docs/quality/knowledge-inline-editing-acceptance.md
  ```

  Confirm only scoped files are staged and no raw content/secrets appear, then:

  ```bash
  git add systems/platform/web/supabase/migrations/*_knowledge_snapshot_ingestion_enforcement.sql systems/platform/web/tests/e2e/knowledge-inline-editing.spec.ts systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts systems/platform/web/tests/e2e/helpers/platform-fixture.ts systems/platform/web/tests/integration/knowledge-inline-editing.test.ts systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql systems/platform/web/lib/supabase/database.types.ts docs/operations/knowledge-inline-editing.md docs/quality/knowledge-inline-editing-acceptance.md
  git commit -m "test(knowledge): verify inline editing rollout"
  ```

---

## Requirement Coverage Matrix

| Design requirement | Implementation tasks | Primary proof |
|---|---:|---|
| Integrated title/Markdown detail editor for file, text, and web | 1, 4, 8, 9 | component and three-kind E2E journeys |
| Immutable originals and no replace/reparse/reset/manual-index detail actions | 4, 7, 9 | service search, absence assertions, upload identity E2E |
| Explicit save, validation, canonical newline, 20 MiB, SHA-256 | 1, 4, 8 | unit boundary tests and exact action result |
| Separate latest and active pointers | 2, 3, 4, 9 | pgTAP/integration pointer assertions |
| Optimistic concurrency and preserved local typing | 1, 3, 4, 8, 9 | reducer, component, two-context E2E |
| Latest wins across save N/N+1 and lease loss | 3, 5 | barrier-based worker/database race tests |
| Old serving revision survives indexing/failure | 3, 5, 10 | activation integration and controlled E2E |
| Same-save retry even when content is unchanged | 3, 8, 10 | distinct revision/job integration and E2E |
| Snapshot-first worker with legacy-ingestion-only fallback | 5, 7 | worker contract tests and production-caller search |
| File/text/web/URL stored-result backfill without parser/fetch | 3, 6 | resolver spies, idempotent integration, verify mode |
| Snapshot-complete new ingestion and web normalized promotion | 7, 10 | ingestion integration, pgTAP, final enforcement |
| Tenant isolation, private Storage, short signed URLs, safe preview | 3, 4, 8, 9 | RLS/privilege, storage, sanitizer, accessibility tests |
| Redacted audit and four lifecycle events | 3, 4, 10 | pgTAP metadata allowlist and acceptance counts |
| Delete invalidates activation before mapping removal | 3, 5, 9, 10 | delete-during-index database/E2E tests |
| Staged additive rollout and retention-safe rollback | 2, 6, 7, 10 | operations runbook and release gates |
| Unit, database/integration, component, and E2E coverage | 1–10 | final verification suite |

## Release Boundaries

- **Release A — storage and lifecycle foundation:** Tasks 1–6. Apply only expansion/lifecycle migrations, deploy the snapshot-aware worker, inventory/backfill/verify legacy results, and leave old ingestion compatibility in place.
- **Release B — snapshot-complete product path:** Tasks 7–9. Apply ingestion-support SQL, deploy updated ingestion services and worker before enabling the detail editor, then run smoke tests.
- **Release C — enforcement:** Task 10 after the observation gate. Apply the final revocations/precondition, regenerate deployed database types, and retain the worker's legacy fallback only until every incomplete compatibility job drains.

Do not combine Release A and final enforcement in one unattended migration push. Each boundary requires its preceding database, backfill, worker, and smoke evidence before the next release begins.
