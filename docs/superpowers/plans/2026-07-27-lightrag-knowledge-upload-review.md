# LightRAG Knowledge Upload and Parsing Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Support approved document and image formats as independent batch uploads, parse each into editable canonical Markdown, require institution-admin approval, and index exactly the approved Markdown into LightRAG.

**Architecture:** Add a signed, asynchronous parse-only API to the AI-plane adapter whose temporary artifacts never enter a LightRAG workspace. Supabase owns upload batches, private originals, parse drafts, review state, optimistic versioning, approval audit, and separate parse/index jobs; the knowledge worker copies parse artifacts into platform Storage and only sends checksum-verified approved Markdown through the existing atomic LightRAG indexing/cutover path. The Next.js management UI provides per-file batch progress and an accessible two-panel source-versus-Markdown review workspace.

**Tech Stack:** Python 3.13, FastAPI 0.140, pinned LightRAG/MinerU integration, LibreOffice converter, PostgreSQL/Supabase Storage/RLS/RPC, Supabase CLI, Next.js 16 App Router, React 19, TypeScript 6, `@supabase/supabase-js` 2.110.7, Zod 4.4.3, shadcn/Base UI, `react-markdown` 10.1.0, `remark-gfm` 4.0.1, `sanitize-html` 2.17.6, Vitest 4, pytest 8, Playwright 1.61, pgTAP, and k6.

## Global Constraints

- Supported formats are exactly PDF; TXT, Markdown, and HTML; PNG, JPEG, and WebP; DOCX, XLSX, and PPTX.
- Legacy DOC, XLS, and PPT; audio; video; general archives; and every format outside the approved set remain unsupported.
- Upload limits are exactly 20 files per batch, 20 MiB per file, and 100 MiB per batch.
- Every uploaded file creates an independent knowledge source, revision, draft, and parse job even when files share a batch.
- The canonical indexing input is the final approved Markdown object. Its SHA-256 checksum must equal both `knowledge_parse_drafts.final_markdown_checksum` and the LightRAG mapping `content_checksum`.
- Originals remain private audit artifacts until coordinated source deletion. Large Markdown and derivative data stay in Storage, never database text/json columns.
- Increase the private `knowledge-files` bucket object limit to 100 MiB for generated derivatives, while server validation continues enforcing 20 MiB on originals and 20 MiB on canonical Markdown. Remove authenticated direct Storage write policies so browser uploads cannot bypass server batch validation; authorized reads remain tenant-scoped and mutations use the already-authorized server/service path.
- Drafts that are not approved must never call `LightRagClient.uploadDocument`, create a LightRAG mapping, appear in query/citation output, or create LightRAG document status.
- Parse and index are separate `knowledge_jobs` operations with distinct retries. Index retry reuses the same immutable final Markdown and checksum.
- Reparse creates a new revision and draft while the currently active revision continues serving until the existing atomic LightRAG cutover succeeds.
- Approval locks the expected draft version and checksum, writes approval audit, freezes the final checksum/path, and creates one index job in one database transaction. Duplicate approval is idempotent.
- PDF/image/page/image-count/pixel/Office expanded-size limits remain `500` pages, `500` embedded images, `25_000_000` pixels per image, `10_000` Office ZIP entries, and `209_715_200` expanded bytes unless the design spec is revised.
- Office inspection rejects macros, embedded executables/OLE, encrypted packages, absolute or parent-traversal ZIP paths, unsafe external relationships, and archive bombs before LibreOffice conversion.
- HTML preview removes scripts, iframes, event handlers, forms, active content, and remote assets, and is rendered in a browser sandbox without script execution.
- Parser warnings exposed to admins are bounded and sanitized. Tokens, signing secrets, database credentials, signed URLs, originals, Markdown, prompts, and raw dependency errors must not enter logs, audit metadata, fixtures, or commits.
- AI-plane parse admission remains one heavy parse at a time. Query admission behavior must not regress.
- All exposed tables have RLS. Tenant authorization uses active institution membership, never `TO authenticated` alone.
- Every privileged function uses `set search_path = ''`, validates its caller or is service-role-only, revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` unless a narrow authenticated call is intended, and grants only the required role.
- Hosted Supabase inspection, migration creation, local testing, push, readback, advisors, and verification run from `systems/platform/web` through Supabase CLI. Dashboard SQL Editor and Supabase MCP are forbidden for hosted changes.
- The execution environment must provide `supabase` on `PATH`. Planning inspection on 2026-07-27 returned `supabase: command not found`; Task 1 is a hard gate until a current CLI is installed, authenticated, linked, and exposes both `supabase db query` and `supabase db advisors`.
- Create the migration with `supabase migration new add_knowledge_parse_review`; do not invent or rename its timestamp.
- If `supabase db query` or `supabase db advisors` is absent, stop implementation and report the required CLI upgrade. Do not use Dashboard or MCP as fallback.
- Preserve unrelated worktree changes, including the existing web-scraping edits observed on 2026-07-27. Run `git status --short` before each commit and stage only the files listed in the active task.

---

## File Structure

### New files

- `contracts/fixtures/lightrag-adapter-v1/parse-completed.json` — shared successful parse manifest fixture.
- `systems/ai-plane/app/parse_jobs.py` — parse-only job state, temporary artifact lifecycle, MinerU/LibreOffice orchestration, quality statistics, and cleanup.
- `systems/ai-plane/tests/unit/test_parse_jobs.py` — canonical Markdown, manifest, quality floor, TTL, and no-indexing unit tests.
- `systems/ai-plane/tests/security/test_parse_security.py` — Office/ZIP/HTML/image/PDF hostile fixture tests.
- `systems/ai-plane/tests/integration/test_parse_only_pipeline.py` — real approved-format parse integration tests under the isolated AI-plane profile.
- `systems/ai-plane/tests/fixtures/build_knowledge_parse_fixtures.py` — deterministic approved-format and hostile fixture generator.
- `systems/platform/web/lib/knowledge/parse-contracts.ts` — TypeScript schemas for parse-only requests, state, manifest, and errors.
- `systems/platform/web/lib/knowledge/parse-client.ts` — signed parse-only adapter client.
- `systems/platform/web/lib/knowledge/review.ts` — draft reads, artifact access, optimistic save/reset/reject/reparse/approve/retry/delete services.
- `systems/platform/web/lib/knowledge/batches.ts` — persisted batch aggregate and per-file query service.
- `systems/platform/web/components/knowledge/upload-batch.tsx` — multi-file validation, independent per-file results, and batch progress.
- `systems/platform/web/components/knowledge/batch-detail.tsx` — persisted batch summary and per-file status/progress list.
- `systems/platform/web/components/knowledge/review-workspace.tsx` — two-panel original/derivative and Markdown editor/rendered preview.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/batches/[batchId]/page.tsx` — reloadable batch progress page.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts` — authorized original/derivative redirect or sanitized HTML response.
- `systems/platform/web/tests/unit/knowledge-parse-contracts.test.ts` — closed-schema and TypeScript client contract tests.
- `systems/platform/web/tests/unit/knowledge-review.test.ts` — version/checksum/storage and action service tests.
- `systems/platform/web/tests/components/upload-batch.test.tsx` — batch limits and partial-success UI tests.
- `systems/platform/web/tests/components/review-workspace.test.tsx` — editor, autosave, reset, action, preview, and accessibility tests.
- `systems/platform/web/tests/integration/knowledge-parse-review.test.ts` — local Supabase lifecycle, RLS, Storage, concurrency, approval, retries, and deletion tests.
- `systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts` — browser upload/review/approval/recovery journey.
- `systems/platform/web/tests/load/knowledge-parse-load.js` — 20-file/100-MiB queue and one-heavy-parse load assertions.
- `systems/platform/web/supabase/tests/knowledge_parse_review.test.sql` — pgTAP state machine, privilege, idempotency, and RLS tests.
- `systems/platform/web/scripts/verify-knowledge-parse-review.sql` — read-only hosted catalog, privilege, lifecycle, and checksum verification.
- `docs/operations/knowledge-parse-review.md` — operating, retry, cleanup, and rollback runbook.
- `docs/quality/knowledge-parse-review-acceptance.md` — fixture matrix and acceptance evidence template.
- `docs/superpowers/evidence/2026-07-27-knowledge-parse-review-supabase-preflight.md` — redacted CLI/link/drift evidence.
- `docs/superpowers/evidence/2026-07-27-knowledge-parse-review-verification.md` — redacted local, hosted, security, E2E, and load results.

The SQL file is created only by the CLI in Task 4. Use the timestamp emitted by `supabase migration new`:

- `systems/platform/web/supabase/migrations/*_add_knowledge_parse_review.sql`

### Modified files

- `contracts/lightrag-adapter-v1.openapi.yaml`
- `systems/ai-plane/app/contracts.py`
- `systems/ai-plane/app/documents.py`
- `systems/ai-plane/app/office.py`
- `systems/ai-plane/app/main.py`
- `systems/ai-plane/app/config.py`
- `systems/ai-plane/tests/contract/test_openapi_contract.py`
- `systems/ai-plane/tests/contract/test_api.py`
- `systems/ai-plane/tests/unit/test_documents.py`
- `systems/ai-plane/compose.test.yml`
- `systems/platform/web/lib/lightrag/contracts.ts`
- `systems/platform/web/lib/lightrag/client.ts`
- `systems/platform/web/lib/knowledge/schema.ts`
- `systems/platform/web/lib/knowledge/types.ts`
- `systems/platform/web/lib/knowledge/service.ts`
- `systems/platform/web/lib/knowledge/queries.ts`
- `systems/platform/web/lib/knowledge/retry.ts`
- `systems/platform/web/lib/supabase/database.types.ts`
- `systems/platform/web/worker/knowledge-worker.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx`
- `systems/platform/web/components/knowledge/add-source-form.tsx`
- `systems/platform/web/components/knowledge/add-source-surface.tsx`
- `systems/platform/web/components/knowledge/knowledge-collection.tsx`
- `systems/platform/web/components/knowledge/source-detail.tsx`
- `systems/platform/web/components/admin/status-badge.tsx`
- `systems/platform/web/lib/management/status.ts`
- `systems/platform/web/components.json`
- `systems/platform/web/package.json`
- `systems/platform/web/package-lock.json`
- `systems/platform/web/tests/unit/knowledge-schema.test.ts`
- `systems/platform/web/tests/unit/knowledge-service.test.ts`
- `systems/platform/web/tests/unit/knowledge-queries.test.ts`
- `systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts`
- `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`
- `systems/platform/web/tests/contract/knowledge-worker.test.ts`
- `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`
- `systems/platform/web/tests/integration/security-boundaries.test.ts`
- `systems/platform/web/tests/integration/storage.test.ts`
- `systems/platform/web/tests/components/add-source-form.test.tsx`
- `systems/platform/web/tests/components/source-detail.test.tsx`
- `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- `docs/operations/lightrag-ai-plane.md`
- `systems/ai-plane/.env.example`
- `systems/platform/.env.example`

### Responsibility boundaries

- `parse_jobs.py` may inspect, convert, call MinerU, build Markdown, and write temporary parse artifacts. It receives no `LightRAG`, `WorkspaceCache`, vector, graph, or document-status object.
- Existing `DocumentService` remains the indexing lifecycle. After this feature, file review indexing invokes it only with `text/markdown` bytes verified against the approved checksum.
- Supabase functions own legal state transitions and idempotency. TypeScript services own Storage object movement and compensate unreferenced objects after an RPC conflict.
- Server action files authenticate with `requireInstitutionAdmin()` and delegate; they do not duplicate lifecycle SQL.
- The worker treats `parse_document`, `index_revision`, and `delete_document` as separate handlers and verifies tenant/source/revision/draft linkage before any external request.
- The browser receives Markdown only for the selected authorized draft and short-lived preview access only for the selected authorized source.
- The review component owns transient editor state and autosave scheduling. The server-returned version is the only version used by subsequent save or approval calls.

---

### Task 1: Gate Supabase work on the required CLI and linked-project state

**Files:**

- Create: `docs/superpowers/evidence/2026-07-27-knowledge-parse-review-supabase-preflight.md`
- Inspect: `systems/platform/web/supabase/config.toml`
- Inspect: `systems/platform/web/supabase/migrations/`

**Interfaces:**

- Consumes: local shell environment and the already-linked Supabase project.
- Produces: a redacted preflight record proving CLI version, supported commands, authentication, link identity, and understood migration history.

- [ ] **Step 1: Verify the executable and current syntax**

  Run from `systems/platform/web`:

  ```bash
  supabase --version
  supabase --help
  supabase migration --help
  supabase migration list --help
  supabase migration new --help
  supabase db --help
  supabase db query --help
  supabase db advisors --help
  supabase db push --help
  supabase gen types --help
  ```

  Expected: every command exits `0`. If the executable, `db query`, or `db advisors` is missing, stop this plan and report the CLI installation/upgrade requirement.

- [ ] **Step 2: Verify authentication and the linked project without printing secrets**

  Use only flags confirmed by Step 1:

  ```bash
  supabase projects list
  supabase status
  supabase migration list
  ```

  Expected: the linked project reference matches `supabase/config.toml`; no token, database password, or connection string is copied into evidence.

- [ ] **Step 3: Compare local and hosted migration history**

  ```bash
  find supabase/migrations -maxdepth 1 -type f -name '*.sql' -printf '%f\n' | sort
  supabase migration list
  git status --short
  ```

  Expected: every divergence is explained before Task 4. Unexplained drift stops execution.

- [ ] **Step 4: Record the redacted preflight**

  Create the evidence document with this exact structure:

  ```markdown
  # Knowledge Parse Review Supabase Preflight

  - Date: 2026-07-27
  - Working directory: `systems/platform/web`
  - CLI version: recorded verbatim from the successful `supabase --version` command
  - `db query`: available
  - `db advisors`: available
  - Authentication: verified
  - Linked project: verified against `supabase/config.toml` (reference redacted)
  - Migration drift: none, or an explicit reviewed explanation
  - Secrets captured: no
  ```

  Replace the descriptive CLI-version sentence with the actual non-secret semantic version before saving.

- [ ] **Step 5: Commit the preflight evidence**

  ```bash
  git status --short
  git add docs/superpowers/evidence/2026-07-27-knowledge-parse-review-supabase-preflight.md
  git commit -m "docs: record knowledge parse review preflight"
  ```

---

### Task 2: Define the closed parse-only adapter contract

**Files:**

- Modify: `contracts/lightrag-adapter-v1.openapi.yaml`
- Create: `contracts/fixtures/lightrag-adapter-v1/parse-completed.json`
- Modify: `systems/ai-plane/app/contracts.py`
- Modify: `systems/platform/web/lib/lightrag/contracts.ts`
- Create: `systems/platform/web/lib/knowledge/parse-contracts.ts`
- Modify: `systems/ai-plane/tests/contract/test_openapi_contract.py`
- Modify: `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`
- Create: `systems/platform/web/tests/unit/knowledge-parse-contracts.test.ts`

**Interfaces:**

- Consumes: existing signed headers, opaque workspace key, UUID idempotency key, correlation ID, and the approved `AdapterMediaType`.
- Produces:
  - `POST /v1/workspaces/{workspaceKey}/parse-jobs`
  - `GET /v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}`
  - `GET /v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/manifest`
  - `GET /v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/artifacts/{artifactName}`
  - `DELETE /v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}`
  - `ParseJobMetadata`
  - `ParseJobResponse`
  - `ParseManifest`
  - `ParseArtifactName = "markdown" | "derivative"`

- [ ] **Step 1: Write failing cross-language contract tests**

  Add these assertions in both Python and TypeScript contract suites:

  ```ts
  const parsePaths = [
    "/v1/workspaces/{workspaceKey}/parse-jobs",
    "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}",
    "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/manifest",
    "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/artifacts/{artifactName}",
  ];
  for (const path of parsePaths) expect(contract.paths[path]).toBeDefined();
  expect(contract.components.schemas.ParseManifest.additionalProperties).toBe(false);
  expect(contract.components.schemas.ParseJobMetadata.properties.mediaType.enum)
    .toEqual(contract.components.schemas.DocumentMetadata.properties.mediaType.enum);
  ```

  ```python
  manifest = ParseManifest.model_validate_json(
      (FIXTURES / "parse-completed.json").read_text()
  )
  assert manifest.inputChecksum == "a" * 64
  assert manifest.markdownChecksum == "b" * 64
  assert manifest.artifacts.markdown == "markdown"
  ```

- [ ] **Step 2: Run the contract tests to verify failure**

  ```bash
  cd systems/ai-plane
  python -m pytest tests/contract/test_openapi_contract.py -q
  cd ../platform/web
  npm test -- tests/contract/lightrag-adapter-contract.test.ts tests/unit/knowledge-parse-contracts.test.ts
  ```

  Expected: FAIL because parse paths and models do not exist.

- [ ] **Step 3: Add exact closed schemas to OpenAPI, Python, and TypeScript**

  Use these field names and shapes in all three languages:

  ```ts
  export const parseJobMetadataSchema = z.object({
    parseJobKey: opaqueKeySchema,
    filename: z.string().min(1).max(180),
    mediaType: adapterMediaTypeSchema,
    inputChecksum: opaqueKeySchema,
  }).strict();

  export const parseJobResponseSchema = z.object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    status: z.enum(["queued", "parsing", "completed", "failed", "deleted"]),
    replayed: z.boolean(),
    failure: z.object({
      code: z.enum([
        "INVALID_DOCUMENT", "UNSUPPORTED_MEDIA_TYPE", "DOCUMENT_LIMIT_EXCEEDED",
        "UNSAFE_OFFICE_DOCUMENT", "PARSER_UNAVAILABLE", "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED", "QUALITY_FLOOR_NOT_MET",
      ]),
      retryable: z.boolean(),
    }).strict().nullable(),
  }).strict();

  export const parseManifestSchema = z.object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    parserVersion: z.string().min(1).max(100),
    pipelineVersion: opaqueKeySchema,
    inputChecksum: opaqueKeySchema,
    markdownChecksum: opaqueKeySchema,
    canonicalMediaType: adapterMediaTypeSchema,
    sectionCount: z.number().int().nonnegative(),
    statistics: z.object({
      textLength: z.number().int().nonnegative(),
      headingCount: z.number().int().nonnegative(),
      tableCount: z.number().int().nonnegative(),
      formulaCount: z.number().int().nonnegative(),
      visualDescriptionCount: z.number().int().nonnegative(),
    }).strict(),
    artifacts: z.object({
      markdown: z.literal("markdown"),
      derivative: z.literal("derivative").nullable(),
    }).strict(),
    warnings: z.array(z.string().min(1).max(300)).max(50),
    expiresAt: z.iso.datetime({ offset: true }),
  }).strict();
  ```

  The Python models use `StrictModel`; OpenAPI uses `additionalProperties: false` at every object level. Mutation POST/DELETE include `Idempotency-Key`; every non-health operation includes the existing authentication/signing headers.

- [ ] **Step 4: Add the shared successful fixture**

  ```json
  {
    "apiVersion": "1",
    "parseJobKey": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "parserVersion": "mineru-local",
    "pipelineVersion": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    "inputChecksum": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "markdownChecksum": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "canonicalMediaType": "application/pdf",
    "sectionCount": 2,
    "statistics": {
      "textLength": 120,
      "headingCount": 2,
      "tableCount": 1,
      "formulaCount": 0,
      "visualDescriptionCount": 1
    },
    "artifacts": {
      "markdown": "markdown",
      "derivative": null
    },
    "warnings": [],
    "expiresAt": "2026-07-28T00:00:00+00:00"
  }
  ```

- [ ] **Step 5: Run contract tests**

  ```bash
  cd systems/ai-plane
  python -m pytest tests/contract/test_openapi_contract.py -q
  cd ../platform/web
  npm test -- tests/contract/lightrag-adapter-contract.test.ts tests/unit/knowledge-parse-contracts.test.ts
  ```

  Expected: PASS.

- [ ] **Step 6: Commit the contract**

  ```bash
  git status --short
  git add contracts/lightrag-adapter-v1.openapi.yaml contracts/fixtures/lightrag-adapter-v1/parse-completed.json systems/ai-plane/app/contracts.py systems/ai-plane/tests/contract/test_openapi_contract.py systems/platform/web/lib/lightrag/contracts.ts systems/platform/web/lib/knowledge/parse-contracts.ts systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts systems/platform/web/tests/unit/knowledge-parse-contracts.test.ts
  git commit -m "feat: define LightRAG parse-only contract"
  ```

---

### Task 3: Implement safe AI-plane parse jobs without LightRAG indexing

**Files:**

- Create: `systems/ai-plane/app/parse_jobs.py`
- Modify: `systems/ai-plane/app/documents.py`
- Modify: `systems/ai-plane/app/office.py`
- Modify: `systems/ai-plane/app/config.py`
- Modify: `systems/ai-plane/app/main.py`
- Modify: `systems/ai-plane/.env.example`
- Create: `systems/ai-plane/tests/unit/test_parse_jobs.py`
- Create: `systems/ai-plane/tests/security/test_parse_security.py`
- Modify: `systems/ai-plane/tests/contract/test_api.py`
- Modify: `systems/ai-plane/tests/unit/test_documents.py`

**Interfaces:**

- Consumes:
  - `inspect_document(body, metadata, ...) -> None`
  - `MinerURawClient(overrides).download_into(raw_dir, source_path, upload_name=...)`
  - `AdmissionController.ingestion()`
- Produces:
  - `ConvertedOffice = { body: bytes; info: DerivativeInfo }`
  - `OfficeConverter.convert(...) -> ConvertedOffice`
  - `ParseJobService.create(workspace_key, metadata, body) -> ParseJobResponse`
  - `ParseJobService.status(workspace_key, parse_job_key) -> ParseJobResponse`
  - `ParseJobService.manifest(workspace_key, parse_job_key) -> ParseManifest`
  - `ParseJobService.artifact(workspace_key, parse_job_key, name) -> tuple[Path, str]`
  - `ParseJobService.delete(workspace_key, parse_job_key) -> ParseJobResponse`
  - temporary root `${AI_PLANE_WORKING_DIR}/parse-jobs/{workspaceKey}/{parseJobKey}`

- [ ] **Step 1: Write failing parse-only and hostile-input tests**

  Include these concrete invariants:

  ```python
  @pytest.mark.asyncio
  async def test_completed_parse_never_receives_a_lightrag_instance(tmp_path):
      service = ParseJobService(
          root=tmp_path,
          admission=AdmissionController(),
          office_converter=AsyncMock(),
          mineru_factory=lambda: fake_mineru("# Kebijakan\n\nIsi kebijakan cukup panjang."),
          pipeline_version="d" * 64,
          ttl_seconds=3600,
      )
      result = await service.create("f" * 64, parse_metadata(), b"plain text")
      await service.wait_for_test_tasks()
      assert (await service.status("f" * 64, result.parseJobKey)).status == "completed"
      assert not hasattr(service, "rag")
      assert not hasattr(service, "workspace_cache")

  def test_office_rejects_parent_paths_and_external_relationships():
      body = office_zip({
          "../escape.xml": b"x",
          "word/_rels/document.xml.rels":
              b'<Relationship Target="https://evil.invalid/x" TargetMode="External"/>',
      })
      with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
          inspect_office(body, DOCX, 10_000, 209_715_200)

  def test_html_markdown_drops_active_and_remote_content():
      markdown = html_to_markdown(
          '<h1>SOP</h1><script>alert(1)</script>'
          '<img src="https://evil.invalid/a.png" onerror="x"><p>Isi</p>'
      )
      assert markdown == "# SOP\n\nIsi\n"
  ```

  Add quality-floor, invalid image, oversized PDF, macro/OLE/encrypted Office, ZIP bomb, TTL purge, idempotent create/delete, canonical LF, manifest-statistic, XLSX multi-sheet, PPTX notes/diagram, and VLM-description cases.

- [ ] **Step 2: Run focused tests to verify failure**

  ```bash
  cd systems/ai-plane
  python -m pytest tests/unit/test_parse_jobs.py tests/security/test_parse_security.py tests/unit/test_documents.py -q
  ```

  Expected: FAIL because `ParseJobService`, strengthened inspection, and returned Office bytes do not exist.

- [ ] **Step 3: Strengthen shared inspection before conversion**

  In `inspect_office`, reject entries with absolute paths, `..`, symlinks, compression ratios above `100`, `[Content_Types].xml` macro-enabled content types, `vbaProject.bin`, `embeddings/`, `oleObject`, `EncryptedPackage`, and `.rels` targets with `TargetMode="External"`. Keep aggregate expanded bytes and entry count checks.

  Use this path predicate:

  ```python
  def unsafe_archive_path(name: str) -> bool:
      normalized = name.replace("\\", "/")
      path = PurePosixPath(normalized)
      return path.is_absolute() or ".." in path.parts or "\x00" in normalized
  ```

  Check declared media type against required Office members (`word/document.xml`, `xl/workbook.xml`, or `ppt/presentation.xml`) so a generic ZIP cannot masquerade as Office.

- [ ] **Step 4: Return the actual Office derivative**

  Change the converter result to:

  ```python
  @dataclass(frozen=True)
  class ConvertedOffice:
      body: bytes
      info: DerivativeInfo

  # successful branch
  pdf_bytes = pdfs[0].read_bytes()
  return ConvertedOffice(
      body=pdf_bytes,
      info=DerivativeInfo(
          mediaType="application/pdf",
          contentChecksum=hashlib.sha256(pdf_bytes).hexdigest(),
          byteSize=len(pdf_bytes),
      ),
  )
  ```

  Update existing indexing tests to expect `converted.body` and `converted.info`.

- [ ] **Step 5: Implement deterministic Markdown builders and statistics**

  `parse_jobs.py` uses:

  ```python
  def canonical_markdown(value: str) -> bytes:
      normalized = value.replace("\r\n", "\n").replace("\r", "\n").strip()
      return (normalized + "\n").encode("utf-8")

  def markdown_statistics(value: str) -> ParseStatistics:
      return ParseStatistics(
          textLength=len(value),
          headingCount=len(re.findall(r"(?m)^#{1,6}\s+", value)),
          tableCount=len(re.findall(r"(?m)^\|.+\|\n\|(?:\s*:?-+:?\s*\|)+", value)),
          formulaCount=len(re.findall(r"\$\$[\s\S]+?\$\$|(?<!\\)\$[^\\n$]+(?<!\\)\$", value)),
          visualDescriptionCount=len(re.findall(r"(?im)^>?\s*(?:visual|gambar|diagram):", value)),
      )
  ```

  TXT is wrapped as plain Markdown; Markdown is normalized; HTML uses a stdlib `HTMLParser` allowlist for `h1`–`h6`, `p`, `ul`, `ol`, `li`, `blockquote`, `pre`, `code`, and tables while ignoring `script`, `style`, `iframe`, `object`, `embed`, `form`, and remote assets. PDF/images/Office use `MinerURawClient`; Office is first converted to PDF and saves `derivative.pdf`. Select one root MinerU `.md` output after safe bundle extraction and reject ambiguity.

  Parse-only MinerU calls use explicit overrides that keep table/formula extraction enabled and turn local image analysis on for images and documents containing figures. Extract safe OOXML labels with `zipfile` plus `xml.etree.ElementTree`: XLSX workbook relationship order supplies one `## Sheet: {name}` section per sheet; PPTX presentation relationship order supplies one `## Slide {number}: {title}` section followed by slide text, notes, and MinerU visual description. Merge these labels with page-scoped MinerU Markdown deterministically so sheet/slide order is stable and every visual description becomes canonical Markdown.

- [ ] **Step 6: Implement the asynchronous job state and quality gate**

  Persist `state.json` with write-to-temp-and-rename, `input`, `raw/`, `markdown.md`, and optional `derivative.pdf`. Run inspection before queueing; acquire `admission.ingestion()` inside the background parse task; set terminal failure codes with retryability.

  The success gate is:

  ```python
  markdown = canonical_markdown(parsed_text)
  visible = re.sub(rb"\s+", b"", markdown)
  if len(visible) < 40:
      raise ParseJobError("QUALITY_FLOOR_NOT_MET", retryable=False)
  if hashlib.sha256(input_bytes).hexdigest() != metadata.inputChecksum:
      raise ParseJobError("INVALID_DOCUMENT", retryable=False)
  ```

  `expiresAt` is creation time plus `AI_PLANE_PARSE_ARTIFACT_TTL_SECONDS=86400`. Startup purges expired parse directories only below the validated parse root.

- [ ] **Step 7: Expose signed routes without acquiring `WorkspaceCache`**

  In `main.py`, instantiate `ParseJobService` independently and add the five contract routes. `POST` uses `run_idempotent`; artifact responses use `FileResponse` with `text/markdown; charset=utf-8` or `application/pdf`; `DELETE` is idempotent. The middleware continues signing and correlation handling.

  Add this regression assertion:

  ```python
  fake_runtime.cache.acquire.assert_not_called()
  fake_runtime.documents.enqueue.assert_not_awaited()
  fake_runtime.pool.execute.assert_not_awaited()
  ```

- [ ] **Step 8: Run AI-plane unit, contract, and security tests**

  ```bash
  cd systems/ai-plane
  python -m pytest tests/unit/test_parse_jobs.py tests/security/test_parse_security.py tests/contract/test_api.py tests/contract/test_openapi_contract.py tests/unit/test_documents.py -q
  python -m ruff check app tests
  ```

  Expected: PASS.

- [ ] **Step 9: Commit parse-only implementation**

  ```bash
  git status --short
  git add systems/ai-plane/app/parse_jobs.py systems/ai-plane/app/documents.py systems/ai-plane/app/office.py systems/ai-plane/app/config.py systems/ai-plane/app/main.py systems/ai-plane/.env.example systems/ai-plane/tests/unit/test_parse_jobs.py systems/ai-plane/tests/security/test_parse_security.py systems/ai-plane/tests/contract/test_api.py systems/ai-plane/tests/unit/test_documents.py
  git commit -m "feat: add safe AI-plane parse-only jobs"
  ```

---

### Task 4: Add the Supabase batch, draft, approval, and job lifecycle

**Files:**

- Create via CLI: `systems/platform/web/supabase/migrations/*_add_knowledge_parse_review.sql`
- Create: `systems/platform/web/supabase/tests/knowledge_parse_review.test.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts`
- Modify: `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`
- Create: `systems/platform/web/tests/integration/knowledge-parse-review.test.ts`

**Interfaces:**

- Consumes: existing `knowledge_sources`, `knowledge_source_revisions`, `knowledge_jobs`, `lightrag_document_mappings`, `audit_events`, and `activate_lightrag_revision`.
- Produces:
  - `knowledge_upload_batches`
  - `knowledge_parse_drafts`
  - `knowledge_batch_status`
  - new `processing_status` values
  - `knowledge_job_operation += parse_document`
  - `knowledge_jobs.draft_id`
  - `complete_knowledge_parse(...)`
  - `save_knowledge_draft(...)`
  - `reset_knowledge_draft(...)`
  - `reject_knowledge_draft(...)`
  - `reparse_knowledge_source(...)`
  - `approve_knowledge_draft(...)`
  - `retry_knowledge_parse(...)`
  - `retry_knowledge_index(...)`
  - `update_knowledge_job_progress(job_id uuid, worker_id text, progress integer)`
  - `create_knowledge_upload_batch(...)`
  - `create_knowledge_file_draft(...)`
  - `refresh_knowledge_batch_status(batch_id uuid)`

- [ ] **Step 1: Create the migration only through the verified CLI**

  ```bash
  cd systems/platform/web
  supabase migration new add_knowledge_parse_review
  find supabase/migrations -maxdepth 1 -type f -name '*_add_knowledge_parse_review.sql' -printf '%p\n'
  ```

  Expected: exactly one CLI-created migration path.

- [ ] **Step 2: Write failing pgTAP lifecycle tests**

  Cover these exact assertions:

  ```sql
  select has_table('public', 'knowledge_upload_batches');
  select has_table('public', 'knowledge_parse_drafts');
  select has_type('public', 'knowledge_batch_status');
  select col_type_is('public', 'knowledge_jobs', 'draft_id', 'uuid');
  select ok(
    'parse_document' = any(enum_range(null::public.knowledge_job_operation)::text[]),
    'parse_document operation exists'
  );
  select throws_ok(
    $$ select * from public.approve_knowledge_draft(
      :'actor_id', :'institution_id', :'draft_id', 1, repeat('a', 64)
    ) $$,
    'DRAFT_NOT_REVIEWABLE'
  );
  ```

  Add atomic `create_knowledge_file_draft`, batch count/byte limits, stored aggregate transitions, duplicate approval returning the same `job_id`, stale save/approval conflict, unapproved index guard, cross-tenant denial, RPC grants, RLS, parse retry versus index retry, and active-revision preservation cases.

- [ ] **Step 3: Run local pgTAP to verify failure**

  Use commands confirmed by Task 1:

  ```bash
  supabase start
  supabase db reset
  supabase test db supabase/tests/knowledge_parse_review.test.sql
  ```

  Expected: FAIL because the new schema and RPCs do not exist.

- [ ] **Step 4: Add enums, tables, constraints, RLS, grants, and indexes**

  The migration must create these authoritative columns:

  ```sql
  create type public.knowledge_review_status as enum (
    'parsing', 'awaiting_review', 'rejected', 'approved', 'parse_failed'
  );

  create type public.knowledge_batch_status as enum (
    'uploading', 'parsing', 'review', 'indexing',
    'completed', 'partial_failure', 'failed'
  );

  create table public.knowledge_upload_batches (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid not null references public.institutions(id) on delete cascade,
    created_by uuid not null references public.profiles(id),
    file_count integer not null check (file_count between 1 and 20),
    total_bytes bigint not null check (total_bytes between 1 and 104857600),
    aggregate_status public.knowledge_batch_status not null default 'uploading',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, institution_id)
  );

  create table public.knowledge_parse_drafts (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid not null,
    source_id uuid not null,
    revision_id uuid not null,
    batch_id uuid,
    review_status public.knowledge_review_status not null default 'parsing',
    parser_version text,
    pipeline_version text,
    original_checksum text not null check (original_checksum ~ '^[a-f0-9]{64}$'),
    parser_markdown_path text,
    edited_markdown_path text,
    derivative_path text,
    parse_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(parse_metadata) = 'object'),
    parse_statistics jsonb not null default '{}'::jsonb check (jsonb_typeof(parse_statistics) = 'object'),
    warnings jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
    version integer not null default 1 check (version > 0),
    error_code text,
    error_message text,
    approved_by uuid references public.profiles(id),
    approved_at timestamptz,
    final_markdown_path text,
    final_markdown_checksum text check (final_markdown_checksum is null or final_markdown_checksum ~ '^[a-f0-9]{64}$'),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, institution_id),
    unique (revision_id),
    foreign key (source_id, institution_id)
      references public.knowledge_sources(id, institution_id) on delete cascade,
    foreign key (revision_id, institution_id)
      references public.knowledge_source_revisions(id, institution_id) on delete cascade,
    foreign key (batch_id, institution_id)
      references public.knowledge_upload_batches(id, institution_id) on delete set null
  );
  ```

  Add enum values `uploaded`, `parsing`, `awaiting_review`, `rejected`, `approved`, `indexing`, `parse_failed`, and `index_failed` to `processing_status`. Add `parse_document` to `knowledge_job_operation`; add nullable `draft_id` with a composite FK; update operation-shape constraints and claim indexes without breaking existing web/text indexing jobs.

  Update `storage.buckets.file_size_limit` for `knowledge-files` to `104857600`, drop authenticated insert/update/delete policies for that bucket, and retain only membership-scoped select. Server services still enforce 20-MiB originals and Markdown before using the service client.

- [ ] **Step 5: Implement atomic lifecycle functions**

  `approve_knowledge_draft` must follow this transaction order:

  ```sql
  select * into target_draft
  from public.knowledge_parse_drafts
  where id = draft_id and institution_id = target_institution_id
  for update;

  if target_draft.review_status = 'approved'
     and target_draft.version = expected_version
     and target_draft.final_markdown_checksum = expected_checksum then
    return query
      select job.id, target_draft.revision_id, target_draft.final_markdown_checksum
      from public.knowledge_jobs job
      where job.draft_id = target_draft.id and job.operation = 'index_revision'
      order by job.created_at limit 1;
    return;
  end if;

  if target_draft.review_status <> 'awaiting_review' then
    raise exception 'DRAFT_NOT_REVIEWABLE';
  end if;
  if target_draft.version <> expected_version
     or target_draft.edited_markdown_path is null
     or target_draft.final_markdown_checksum is not null then
    raise exception 'DRAFT_VERSION_CONFLICT';
  end if;
  ```

  Then freeze the supplied path/checksum already verified by the service, set source/revision to `approved`, insert `knowledge.approved` audit with version/checksum but no content/path, and insert exactly one `index_revision` job. Add a partial unique index on `knowledge_jobs(draft_id)` for `operation = 'index_revision'`.

  `complete_knowledge_parse` is service-role-only and validates the active lease before changing a draft to `awaiting_review`. `save_knowledge_draft` increments `version` only when `expected_version` matches. `reset` points `edited_markdown_path` to the parser object and increments version. `reparse` creates a new revision/draft/parse job without changing `active_revision_id`.

  `save_knowledge_draft` accepts both `awaiting_review` and `rejected`; saving a rejected draft returns it to `awaiting_review`, clears the rejection error, and increments the version. `update_knowledge_job_progress` accepts only the current unexpired lease owner and a monotonic value from `0` through `99`; completion functions set `100`.

  `create_knowledge_upload_batch` verifies the institution admin and exact batch limits. `create_knowledge_file_draft` verifies the same actor, locks the batch, inserts source/revision/draft/parse-job rows as one transaction, and increments no counter beyond the batch’s declared file count/bytes. `refresh_knowledge_batch_status` derives and stores the aggregate from every draft/job in that batch and is called by create, claim, complete, fail, reject, approve, activate, and retry functions.

- [ ] **Step 6: Preserve retry and cutover semantics**

  Update `claim_knowledge_job`, `fail_knowledge_job`, and activation state mapping:

  - terminal parse failure -> draft/source `parse_failed`;
  - terminal index failure -> draft stays `approved`, source `index_failed`, final path/checksum unchanged;
  - parse retry -> same unapproved draft, new parse job idempotency generation;
  - index retry -> same approved draft/revision/final checksum;
  - successful activation -> source `ready`, draft remains `approved`, old mapping deletion stays coordinated.

- [ ] **Step 7: Apply locally and regenerate TypeScript types**

  Use flags confirmed by CLI help:

  ```bash
  supabase db reset
  supabase test db supabase/tests/knowledge_parse_review.test.sql
  supabase gen types typescript --local > /tmp/knowledge-parse-review.database.types.ts
  diff -u lib/supabase/database.types.ts /tmp/knowledge-parse-review.database.types.ts
  ```

  Review the diff, then replace `lib/supabase/database.types.ts` with the CLI output using a non-destructive file copy and verify the generated file contains the new tables, enum values, columns, and RPC signatures.

- [ ] **Step 8: Run schema and integration tests**

  ```bash
  npm test -- tests/unit/knowledge-job-lifecycle-migration.test.ts
  npm run test:integration -- tests/integration/knowledge-parse-review.test.ts tests/integration/lightrag-control-plane.test.ts
  supabase test db supabase/tests/knowledge_parse_review.test.sql
  ```

  Expected: PASS.

- [ ] **Step 9: Review migration security and commit**

  ```bash
  supabase db advisors --local
  git diff --check
  git status --short
  git add supabase/migrations/*_add_knowledge_parse_review.sql supabase/tests/knowledge_parse_review.test.sql lib/supabase/database.types.ts tests/unit/knowledge-job-lifecycle-migration.test.ts tests/integration/knowledge-parse-review.test.ts tests/integration/lightrag-control-plane.test.ts
  git commit -m "feat: add knowledge parse review lifecycle"
  ```

---

### Task 5: Add multi-file upload validation and independent source creation

**Files:**

- Modify: `systems/platform/web/lib/knowledge/schema.ts`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Create: `systems/platform/web/lib/knowledge/batches.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/batches/[batchId]/page.tsx`
- Create: `systems/platform/web/components/knowledge/upload-batch.tsx`
- Create: `systems/platform/web/components/knowledge/batch-detail.tsx`
- Modify: `systems/platform/web/components/knowledge/add-source-form.tsx`
- Modify: `systems/platform/web/components/knowledge/add-source-surface.tsx`
- Modify: `systems/platform/web/tests/unit/knowledge-schema.test.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Create: `systems/platform/web/tests/components/upload-batch.test.tsx`
- Create: `systems/platform/web/tests/components/knowledge-batch-detail.test.tsx`
- Modify: `systems/platform/web/tests/components/add-source-form.test.tsx`

**Interfaces:**

- Consumes: Task 4 tables and `parse_document` job operation.
- Produces:
  - `KNOWLEDGE_UPLOAD_ACCEPT`
  - `validateKnowledgeBatch(files: File[])`
  - `inspectKnowledgeFile(file: File) -> Promise<InspectedKnowledgeFile>`
  - `createFileBatch(input) -> Promise<KnowledgeBatchResult>`
  - `getKnowledgeBatchDetail(input) -> Promise<KnowledgeBatchDetail>`
  - `KnowledgeBatchResult = { batchId: string; files: Array<{ name: string; sourceId?: string; error?: string }> }`

- [ ] **Step 1: Write failing validation and partial-success tests**

  ```ts
  const approved = [
    ["a.pdf", "application/pdf"], ["a.txt", "text/plain"],
    ["a.md", "text/markdown"], ["a.html", "text/html"],
    ["a.png", "image/png"], ["a.jpg", "image/jpeg"], ["a.webp", "image/webp"],
    ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ] as const;
  for (const [name, type] of approved) {
    expect(validateKnowledgeFile(new File(["x"], name, { type })).ok).toBe(true);
  }
  expect(validateKnowledgeBatch(Array.from({ length: 21 }, (_, i) =>
    new File(["x"], `${i}.txt`, { type: "text/plain" })
  ))).toEqual(expect.objectContaining({ ok: false }));
  ```

  Component test: one invalid `.exe` and one valid `.txt` produce a per-file error and one successful submission; neither result cancels the other.

- [ ] **Step 2: Run focused tests to verify failure**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-schema.test.ts tests/unit/knowledge-service.test.ts tests/components/upload-batch.test.tsx tests/components/knowledge-batch-detail.test.tsx tests/components/add-source-form.test.tsx
  ```

  Expected: FAIL on the expanded set, batch limits, and multi-file UI.

- [ ] **Step 3: Implement extension/MIME declarations and browser limits**

  ```ts
  export const MAX_KNOWLEDGE_FILES = 20;
  export const MAX_KNOWLEDGE_FILE_BYTES = 20 * 1024 * 1024;
  export const MAX_KNOWLEDGE_BATCH_BYTES = 100 * 1024 * 1024;
  export const KNOWLEDGE_UPLOAD_ACCEPT =
    ".pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx";
  ```

  `validateKnowledgeBatch` returns per-file issues plus batch issues. Generic/empty browser MIME is normalized only from an approved extension; mismatched non-generic declared MIME is rejected.

- [ ] **Step 4: Implement server-side magic-byte inspection**

  Detect PDF signature, PNG signature, JPEG SOI, RIFF/WEBP, ZIP/OOXML, and strict UTF-8 text. For OOXML, validate the required root member and reject macros/unsafe names before upload; AI plane repeats the complete inspection as the security boundary.

  Return:

  ```ts
  type InspectedKnowledgeFile = {
    bytes: Uint8Array;
    safeName: string;
    canonicalMediaType: AdapterMediaType;
    checksum: string;
  };
  ```

- [ ] **Step 5: Create a batch and independent sources transactionally per file**

  Validate all files and totals first, call `create_knowledge_upload_batch` for the valid subset, then process valid files independently. For each valid file:

  - upload original to `${institutionId}/${sourceId}/original/${uuid}-${safeName}`;
  - call `create_knowledge_file_draft` to atomically insert source with `status = 'uploaded'`, revision, draft with input checksum, and tied `parse_document` job;
  - remove only that file’s uploaded Storage object if its RPC fails.

  Return sanitized per-file errors. Do not roll back successful siblings.

- [ ] **Step 6: Build the uploader with installed shadcn primitives**

  Use `FieldGroup`, `Field`, `Input`, `Progress`, `Alert`, and `Badge`. The file input has `multiple` and `accept={KNOWLEDGE_UPLOAD_ACCEPT}`. Render each filename, byte size, upload state, and error text. Keep the existing direct text-source tab on its existing direct-index lifecycle because this spec changes uploaded file review, not pasted-text or web-scraping lifecycle.

  After submission, link to `/workspace/{institutionSlug}/knowledge/batches/{batchId}`. `getKnowledgeBatchDetail` authorizes the institution and returns stored aggregate status plus each initial draft’s source title, source status, review status, job progress, safe error, and review URL. `BatchDetail` polls while aggregate status is `uploading`, `parsing`, or `indexing`; a reload preserves the complete batch view.

- [ ] **Step 7: Run upload tests and typecheck**

  ```bash
  npm test -- tests/unit/knowledge-schema.test.ts tests/unit/knowledge-service.test.ts tests/components/upload-batch.test.tsx tests/components/knowledge-batch-detail.test.tsx tests/components/add-source-form.test.tsx
  npm run typecheck
  ```

  Expected: PASS.

- [ ] **Step 8: Commit upload batching**

  ```bash
  git status --short
  git add lib/knowledge/schema.ts lib/knowledge/types.ts lib/knowledge/service.ts lib/knowledge/batches.ts 'app/(management)/workspace/[institutionSlug]/knowledge/actions.ts' 'app/(management)/workspace/[institutionSlug]/knowledge/batches/[batchId]/page.tsx' components/knowledge/upload-batch.tsx components/knowledge/batch-detail.tsx components/knowledge/add-source-form.tsx components/knowledge/add-source-surface.tsx tests/unit/knowledge-schema.test.ts tests/unit/knowledge-service.test.ts tests/components/upload-batch.test.tsx tests/components/knowledge-batch-detail.test.tsx tests/components/add-source-form.test.tsx
  git commit -m "feat: add independent multi-file knowledge uploads"
  ```

---

### Task 6: Teach the platform client and worker to parse first and index approved Markdown

**Files:**

- Create: `systems/platform/web/lib/knowledge/parse-client.ts`
- Modify: `systems/platform/web/lib/knowledge/retry.ts`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/tests/contract/knowledge-worker.test.ts`
- Create: `systems/platform/web/tests/unit/knowledge-parse-client.test.ts`
- Modify: `systems/platform/web/tests/integration/knowledge-parse-review.test.ts`

**Interfaces:**

- Consumes:
  - Task 2 parse contract
  - `complete_knowledge_parse`
  - existing `indexRevisionForScopes`
- Produces:
  - `LightRagParseClient.createParseJob(...)`
  - `LightRagParseClient.getParseJob(...)`
  - `LightRagParseClient.getParseManifest(...)`
  - `LightRagParseClient.downloadParseArtifact(...)`
  - `LightRagParseClient.deleteParseJob(...)`
  - worker handlers `processParseJob`, `processIndexJob`, `processDeleteJob`

- [ ] **Step 1: Write failing signed-client and worker isolation tests**

  ```ts
  it("never indexes a parse_document job", async () => {
    await worker.process(parseJob);
    expect(parseClient.createParseJob).toHaveBeenCalledOnce();
    expect(lightragClient.uploadDocument).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenCalledWith(
      "complete_knowledge_parse",
      expect.objectContaining({ job_id: parseJob.id, draft_id: parseJob.draft_id }),
    );
  });

  it("indexes only immutable approved Markdown", async () => {
    await worker.process(indexJob);
    expect(lightragClient.uploadDocument).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        mediaType: "text/markdown",
        contentChecksum: approvedChecksum,
      }),
      approvedBytes,
      expect.any(String),
      expect.any(AbortSignal),
    );
  });
  ```

  Add manifest/input mismatch, manifest/artifact checksum mismatch, adapter timeout retry, lease loss, duplicate delivery, cleanup acknowledgement, and index retry tests.

- [ ] **Step 2: Run tests to verify failure**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/knowledge-parse-client.test.ts tests/contract/knowledge-worker.test.ts
  ```

  Expected: FAIL because the parse client and separated handlers do not exist.

- [ ] **Step 3: Implement the signed parse client**

  Reuse the private signing request primitive from `LightRagClient` by extracting it into a shared protected helper or composing a common `SignedAdapterTransport`. Bound JSON responses to `65_536` bytes, Markdown to `20_971_520` bytes, and derivative to `104_857_600` bytes. Validate every JSON response with Task 2 Zod schemas.

- [ ] **Step 4: Split worker dispatch by operation**

  Extend claimed jobs with `draft_id`:

  ```ts
  switch (job.operation) {
    case "parse_document":
      await this.processParseJob(context);
      break;
    case "index_revision":
      await this.processIndexJob(context);
      break;
    case "delete_document":
      await this.processDeleteJob(context);
      break;
  }
  ```

  Common context owns one lease renewal timer and abort signal. Every handler rechecks source/revision/draft institution IDs.

- [ ] **Step 5: Implement parse artifact copy and acknowledgement**

  Parse flow:

  1. download the original;
  2. verify SHA-256 equals `original_checksum`;
  3. create parse job with `idempotencyKey = knowledge job id`;
  4. poll status until completed/failed while the Supabase lease renews;
  5. fetch manifest and verify input checksum;
  6. download Markdown and derivative;
  7. verify artifact checksums;
  8. upload immutable parser/derivative objects under the draft prefix;
  9. call `complete_knowledge_parse`;
  10. call adapter delete to acknowledge copied artifacts.

  Adapter cleanup failure after database completion is logged only as a sanitized warning and is later covered by TTL.

  Call `update_knowledge_job_progress` with `10` after original verification, `30` after adapter acceptance, `70` after terminal manifest retrieval, and `90` after platform artifact upload. The collection/detail UI reads this job progress rather than inventing a client-side percentage.

- [ ] **Step 6: Implement approved-only indexing**

  For a job with `draft_id`, load a draft whose `review_status = 'approved'`, `final_markdown_path` and `final_markdown_checksum` are non-null. Download those exact bytes, hash them, reject mismatch as terminal `APPROVED_MARKDOWN_CHECKSUM_MISMATCH`, and pass only those Markdown bytes into existing `indexRevisionForScopes`. Existing text/web jobs with `draft_id is null` retain their current behavior.

- [ ] **Step 7: Classify parse and index failures separately**

  Terminal: invalid input, unsafe Office, limits, quality floor, checksum mismatch. Retryable: adapter overload/timeout, MinerU/converter/Storage/dependency availability, lease expiry before side effects. Preserve the approved draft and final artifact on every index failure.

- [ ] **Step 8: Run worker and integration tests**

  ```bash
  npm test -- tests/unit/knowledge-parse-client.test.ts tests/contract/knowledge-worker.test.ts
  npm run test:integration -- tests/integration/knowledge-parse-review.test.ts
  npm run typecheck
  ```

  Expected: PASS.

- [ ] **Step 9: Commit worker separation**

  ```bash
  git status --short
  git add lib/knowledge/parse-client.ts lib/knowledge/retry.ts worker/knowledge-worker.ts tests/unit/knowledge-parse-client.test.ts tests/contract/knowledge-worker.test.ts tests/integration/knowledge-parse-review.test.ts
  git commit -m "feat: separate knowledge parsing from approved indexing"
  ```

---

### Task 7: Implement draft review services, concurrency, retries, and secure previews

**Files:**

- Create: `systems/platform/web/lib/knowledge/review.ts`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts`
- Create: `systems/platform/web/tests/unit/knowledge-review.test.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Modify: `systems/platform/web/tests/integration/security-boundaries.test.ts`
- Modify: `systems/platform/web/tests/integration/storage.test.ts`

**Interfaces:**

- Consumes: Task 4 RPCs and Task 6 Storage layout.
- Produces:
  - `KnowledgeReviewDetail`
  - `getKnowledgeReviewDetail(input)`
  - `saveKnowledgeDraft(input: { markdown; expectedVersion })`
  - `resetKnowledgeDraft(input)`
  - `rejectKnowledgeDraft(input)`
  - `reparseKnowledgeSource(input)`
  - `approveKnowledgeDraft(input)`
  - `retryKnowledgeParse(input)`
  - `retryKnowledgeIndex(input)`
  - `getKnowledgeOriginalPreview(input)`

- [ ] **Step 1: Write failing service and preview security tests**

  Include:

  ```ts
  await expect(saveKnowledgeDraft({
    actorId, institutionId, sourceId, draftId,
    markdown: "# changed", expectedVersion: 3,
  })).rejects.toThrow("Draf telah berubah");

  expect(sanitizeKnowledgeHtml(
    '<script>x</script><iframe src="x"></iframe><img src="https://x"><h1>SOP</h1>'
  )).toBe("<h1>SOP</h1>");
  ```

  Add reset, reject, reparse, duplicate approval, approved checksum/path, signed URL expiry, expired URL, cross-tenant source/draft IDs, and deletion artifact enumeration.

- [ ] **Step 2: Run focused tests to verify failure**

  ```bash
  npm test -- tests/unit/knowledge-review.test.ts tests/unit/knowledge-service.test.ts
  npm run test:integration -- tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  ```

  Expected: FAIL because the review service and preview route do not exist.

- [ ] **Step 3: Implement the review DTO and authorized load**

  ```ts
  export type KnowledgeReviewDetail = {
    sourceId: string;
    draftId: string;
    title: string;
    mediaType: AdapterMediaType;
    reviewStatus: "parsing" | "awaiting_review" | "rejected" | "approved" | "parse_failed";
    sourceStatus: KnowledgeProcessingStatus;
    version: number;
    markdown: string | null;
    originalPreviewUrl: string;
    parserVersion: string | null;
    pipelineVersion: string | null;
    statistics: ParseStatistics | null;
    warnings: string[];
    error: { code: string; message: string } | null;
    approvedAt: string | null;
    finalChecksum: string | null;
  };
  ```

  Query by `(sourceId, institutionId)` and select the newest draft. Download only the current edited/parser Markdown path after verifying it remains below `${institutionId}/${sourceId}/`.

- [ ] **Step 4: Implement optimistic autosave and approval artifact freezing**

  Autosave canonicalizes LF, enforces UTF-8 and a 20-MiB byte bound, hashes bytes, uploads an immutable `edited-v{nextVersion}-{checksum}.md`, and calls `save_knowledge_draft`. On conflict, remove the unreferenced object and return a sanitized conflict.

  Approval first saves pending editor content, then copies the exact referenced edited object to immutable `final-{checksum}.md`, verifies the copied bytes, and calls `approve_knowledge_draft` with expected version, final path, and checksum.

- [ ] **Step 5: Implement reset, reject, reparse, and separate retry methods**

  Every method calls the matching narrow RPC after `assertActorAccess`. `retryKnowledgeIndex` is exposed only for `index_failed` with an approved draft; `retryKnowledgeParse` only for `parse_failed`; reparse always creates a new revision/draft.

- [ ] **Step 6: Implement secure original/derivative preview**

  The route authenticates via institution slug and source. For PDF/image/Office derivative, redirect to a fresh 60-second signed Storage URL. For HTML, download on the server, sanitize with:

  ```ts
  sanitizeHtml(html, {
    allowedTags: [
      "article", "section", "header", "footer", "h1", "h2", "h3", "h4",
      "h5", "h6", "p", "ul", "ol", "li", "blockquote", "pre", "code",
      "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "br",
    ],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
  });
  ```

  Return `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`. TXT/Markdown return escaped `<pre>` HTML with the same CSP.

- [ ] **Step 7: Coordinate deletion across every artifact**

  Request LightRAG deactivation first. After mappings/jobs are terminal, remove original, every draft/parser/edit/final Markdown, and derivative below the validated source prefix. Retain audit rows. A Storage cleanup failure records only a safe code/count and remains retryable; never mark partial deletion complete.

- [ ] **Step 8: Run service and security tests**

  ```bash
  npm test -- tests/unit/knowledge-review.test.ts tests/unit/knowledge-service.test.ts
  npm run test:integration -- tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts tests/integration/knowledge-parse-review.test.ts
  npm run typecheck
  ```

  Expected: PASS.

- [ ] **Step 9: Commit review services**

  ```bash
  git status --short
  git add lib/knowledge/review.ts lib/knowledge/types.ts lib/knowledge/service.ts 'app/(management)/workspace/[institutionSlug]/knowledge/actions.ts' 'app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts' tests/unit/knowledge-review.test.ts tests/unit/knowledge-service.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  git commit -m "feat: add secure knowledge draft review services"
  ```

---

### Task 8: Build per-file status and the two-panel Markdown review UI

**Files:**

- Add with shadcn CLI: `systems/platform/web/components/ui/resizable.tsx`
- Modify: `systems/platform/web/components.json`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/package-lock.json`
- Create: `systems/platform/web/components/knowledge/review-workspace.tsx`
- Modify: `systems/platform/web/components/knowledge/knowledge-collection.tsx`
- Modify: `systems/platform/web/components/knowledge/source-detail.tsx`
- Modify: `systems/platform/web/components/admin/status-badge.tsx`
- Modify: `systems/platform/web/lib/management/status.ts`
- Modify: `systems/platform/web/lib/knowledge/queries.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx`
- Create: `systems/platform/web/tests/components/review-workspace.test.tsx`
- Modify: `systems/platform/web/tests/components/source-detail.test.tsx`
- Modify: `systems/platform/web/tests/unit/knowledge-queries.test.ts`

**Interfaces:**

- Consumes: `KnowledgeReviewDetail` and bound actions from Task 7.
- Produces: accessible upload/list/review states and autosave calls using the latest server version.

- [ ] **Step 1: Write failing review interaction tests**

  ```tsx
  render(<ReviewWorkspace
    detail={detail({ reviewStatus: "awaiting_review", version: 4 })}
    onSave={onSave}
    onReset={onReset}
    onReject={onReject}
    onReparse={onReparse}
    onApprove={onApprove}
  />);
  await user.clear(screen.getByLabelText("Markdown hasil parsing"));
  await user.type(screen.getByLabelText("Markdown hasil parsing"), "# Revisi");
  await vi.advanceTimersByTimeAsync(800);
  expect(onSave).toHaveBeenCalledWith({ markdown: "# Revisi", expectedVersion: 4 });
  expect(await screen.findByText("Tersimpan • versi 5")).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Pratinjau" }));
  expect(screen.getByRole("heading", { name: "Revisi" })).toBeInTheDocument();
  ```

  Add keyboard-resizable panels, mobile stacking, approval label with version, reset confirmation, edit conflict, retry buttons, Office derivative iframe, direct image, sanitized HTML sandbox, status text, and no batch-approval action.

- [ ] **Step 2: Run component tests to verify failure**

  ```bash
  npm test -- tests/components/review-workspace.test.tsx tests/components/source-detail.test.tsx tests/unit/knowledge-queries.test.ts
  ```

  Expected: FAIL because the review workspace and expanded statuses do not exist.

- [ ] **Step 3: Add the current shadcn resizable component**

  ```bash
  npx shadcn@latest add resizable --dry-run
  npx shadcn@latest add resizable
  ```

  Read the added file. Confirm Base UI project paths, semantic tokens, and `react-resizable-panels` lockfile pin. Do not overwrite any existing component.

- [ ] **Step 4: Expand typed status mapping and collection progress**

  Add Indonesian labels for `uploaded`, `parsing`, `awaiting_review`, `rejected`, `approved`, `indexing`, `ready`, `parse_failed`, and `index_failed`. `getKnowledgeCollection` returns per-status counts and `hasActiveJobs` for uploaded/parsing/indexing. Batch/source rows show text labels and `Progress`; each file links independently to review.

- [ ] **Step 5: Build the responsive two-panel review workspace**

  Desktop composition:

  ```tsx
  <ResizablePanelGroup orientation="horizontal">
    <ResizablePanel defaultSize="50%">
      <OriginalPreview detail={detail} />
    </ResizablePanel>
    <ResizableHandle withHandle />
    <ResizablePanel defaultSize="50%">
      <Tabs defaultValue="editor">
        <TabsList>
          <TabsTrigger value="editor">Editor</TabsTrigger>
          <TabsTrigger value="preview">Pratinjau</TabsTrigger>
        </TabsList>
        <TabsContent value="editor">
          <Textarea aria-label="Markdown hasil parsing" />
        </TabsContent>
        <TabsContent value="preview">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </TabsContent>
      </Tabs>
    </ResizablePanel>
  </ResizablePanelGroup>
  ```

  On narrow screens, render the same panels in a vertical flex stack. Use semantic shadcn colors, `gap-*`, installed `Alert`, `Badge`, `Button`, `Tabs`, `Textarea`, `Spinner`, and `Progress`.

  Render explicit `Simpan`, `Reset ke hasil parser`, `Parsing ulang`, `Tolak`, and `Setujui versi {version} lalu indeks` controls. `Simpan` flushes immediately; autosave uses the same function. There is no batch-level approval control. A rejected draft remains editable, and its next successful save returns it to `awaiting_review`.

- [ ] **Step 6: Implement autosave without render waterfalls**

  Keep `versionRef`, pending timer, and abort generation in refs. Schedule save 800 ms after the latest edit; flush before reset/reparse/reject/approve; update editor version only from the action result. Use `startTransition` for save status and `useDeferredValue` for rendered Markdown preview. Do not fetch the detail again after each keystroke.

- [ ] **Step 7: Wire source detail actions and preview**

  The server page loads authorization and review detail in parallel where independent. The approve button says `Setujui versi {version} lalu indeks`. Disable editing after approval; show immutable checksum, approver time, parser/pipeline version, warnings, statistics, and separate retry parsing/indexing actions.

- [ ] **Step 8: Run component, accessibility, type, and lint checks**

  ```bash
  npm test -- tests/components/review-workspace.test.tsx tests/components/source-detail.test.tsx tests/unit/knowledge-queries.test.ts
  npm run typecheck
  npm run lint
  ```

  Expected: PASS with no accessibility warnings.

- [ ] **Step 9: Commit the review UI**

  ```bash
  git status --short
  git add components/ui/resizable.tsx components.json package.json package-lock.json components/knowledge/review-workspace.tsx components/knowledge/knowledge-collection.tsx components/knowledge/source-detail.tsx components/admin/status-badge.tsx lib/management/status.ts lib/knowledge/queries.ts 'app/(management)/workspace/[institutionSlug]/knowledge/page.tsx' 'app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx' tests/components/review-workspace.test.tsx tests/components/source-detail.test.tsx tests/unit/knowledge-queries.test.ts
  git commit -m "feat: add knowledge parsing review workspace"
  ```

---

### Task 9: Add real-format integration, E2E, recovery, and load coverage

**Files:**

- Create: `systems/ai-plane/tests/fixtures/build_knowledge_parse_fixtures.py`
- Create: `systems/ai-plane/tests/integration/test_parse_only_pipeline.py`
- Modify: `systems/ai-plane/compose.test.yml`
- Create: `systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Create: `systems/platform/web/tests/load/knowledge-parse-load.js`
- Modify: `systems/platform/web/tests/integration/knowledge-parse-review.test.ts`

**Interfaces:**

- Consumes: complete feature from Tasks 2–8.
- Produces: executable evidence for every approved format, isolation boundary, recovery case, and maximum batch.

- [ ] **Step 1: Generate deterministic fixtures**

  The generator creates:

  - native and scanned PDF;
  - TXT, Markdown, active HTML;
  - PNG, JPEG, WebP;
  - DOCX with headings/table/image;
  - XLSX with two named sheets and tables;
  - PPTX with title/text/notes/diagram;
  - macro/embedded executable/external relationship/path traversal/ZIP bomb Office;
  - malformed/oversized image and oversized-page PDF.

  Fixtures contain synthetic Indonesian public-service text only and no credentials or production content.

- [ ] **Step 2: Write the real parse-only integration test**

  ```python
  @pytest.mark.parametrize("fixture_name", APPROVED_FIXTURES)
  async def test_approved_fixture_reaches_completed_without_lightrag_rows(
      adapter_client, postgres_pool, fixture_name
  ):
      created = await adapter_client.create_parse_job(fixture_name)
      manifest = await adapter_client.wait_manifest(created["parseJobKey"])
      markdown = await adapter_client.download_markdown(created["parseJobKey"])
      assert hashlib.sha256(markdown).hexdigest() == manifest["markdownChecksum"]
      assert await postgres_pool.fetchval(
          "select count(*) from gemastik_documents where document_key = $1",
          created["parseJobKey"],
      ) == 0
  ```

  Assert XLSX sheet headings, PPTX slide headings/notes/visual descriptions, image VLM description, Office derivative, formula/table counts, and one active heavy parse in readiness.

- [ ] **Step 3: Write database recovery and duplicate-delivery integration cases**

  Test mixed-success batch, stale edit, reject/reset, retry parse, retry index, worker restart, expired lease, duplicate claim delivery, adapter timeout, failure immediately after approval, replacement cutover, and coordinated delete. Query LightRAG before approval and assert no mapping/document/citation.

- [ ] **Step 4: Write browser E2E**

  The Playwright journey uploads a PDF plus an invalid file, watches independent statuses, opens the PDF/Markdown panels, edits and autosaves, resets, reparses, rejects, returns to review, approves, waits for ready, asks the gov agent, and asserts the citation points to the original source. A second tenant cannot open the review/original route.

- [ ] **Step 5: Write the maximum-batch load scenario**

  Submit 20 files totaling exactly or just below `104_857_600` bytes, poll batch rows, and assert:

  ```js
  check(snapshot, {
    "all files terminal": (s) => s.files.every((f) => terminal.has(f.status)),
    "heavy parse concurrency is one": (s) => s.adapter.queue.activeIngestions <= 1,
    "one failure does not block siblings": (s) => s.files.some((f) => f.status === "awaiting_review"),
  });
  ```

- [ ] **Step 6: Run integration, E2E, recovery, and load suites**

  ```bash
  cd systems/ai-plane
  python tests/fixtures/build_knowledge_parse_fixtures.py
  AI_PLANE_INTEGRATION=1 python -m pytest tests/integration/test_parse_only_pipeline.py -q
  cd ../platform/web
  npm run test:integration -- tests/integration/knowledge-parse-review.test.ts
  npm run test:e2e -- tests/e2e/knowledge-upload-review.spec.ts
  k6 run tests/load/knowledge-parse-load.js
  ```

  Expected: PASS; adapter snapshot never exceeds one active heavy parse.

- [ ] **Step 7: Commit acceptance coverage**

  ```bash
  git status --short
  git add systems/ai-plane/tests/fixtures/build_knowledge_parse_fixtures.py systems/ai-plane/tests/integration/test_parse_only_pipeline.py systems/ai-plane/compose.test.yml systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts systems/platform/web/tests/e2e/helpers/platform-fixture.ts systems/platform/web/tests/load/knowledge-parse-load.js systems/platform/web/tests/integration/knowledge-parse-review.test.ts
  git commit -m "test: cover knowledge parse review acceptance"
  ```

---

### Task 10: Document operations and verify local release readiness

**Files:**

- Create: `docs/operations/knowledge-parse-review.md`
- Create: `docs/quality/knowledge-parse-review-acceptance.md`
- Modify: `docs/operations/lightrag-ai-plane.md`
- Modify: `systems/platform/.env.example`
- Create: `docs/superpowers/evidence/2026-07-27-knowledge-parse-review-verification.md`

**Interfaces:**

- Consumes: all implementation and test commands.
- Produces: operator runbook, acceptance matrix, rollback procedure, and redacted verification evidence.

- [ ] **Step 1: Write the operating runbook**

  Document:

  - state meanings and permitted admin actions;
  - parse versus index retry diagnosis;
  - lease/duplicate delivery behavior;
  - parse artifact TTL and acknowledgement cleanup;
  - Storage path layout and coordinated delete;
  - approved-checksum verification;
  - one-heavy-parse admission;
  - rollback that stops new uploads/worker claims without deleting approved active mappings;
  - sanitized log fields and forbidden sensitive fields.

- [ ] **Step 2: Write the acceptance matrix**

  Use rows for every approved format and hostile/recovery case, and columns for upload validation, parse result, derivative, editable review, approval checksum, indexing, query/citation, cleanup, and evidence command. Mark a row passed only after its command output is captured in the verification document.

- [ ] **Step 3: Run the complete local verification**

  ```bash
  cd systems/ai-plane
  python -m pytest -q
  python -m ruff check app tests
  cd ../platform/web
  npm test
  npm run test:integration
  npm run test:acceptance
  npm run test:e2e -- tests/e2e/knowledge-upload-review.spec.ts
  npm run typecheck
  npm run lint
  npm run build
  supabase test db
  supabase db advisors --local
  ```

  Expected: every command PASS. Record command, exit code, duration, and non-sensitive summary.

- [ ] **Step 4: Verify no draft reached LightRAG**

  Run a read-only local query that joins unapproved drafts to mappings and expect zero:

  ```sql
  select count(*) as leaked_drafts
  from public.knowledge_parse_drafts draft
  join public.lightrag_document_mappings mapping
    on mapping.revision_id = draft.revision_id
  where draft.review_status <> 'approved';
  ```

  Also compare every approved serving mapping checksum to its draft final checksum and expect no mismatches.

- [ ] **Step 5: Scan changed files and evidence for sensitive content**

  ```bash
  git diff --check
  git diff --name-only
  rg -n "(service_role|Bearer [A-Za-z0-9._~-]{20,}|postgres(?:ql)?://|signedUrl|AI_PLANE_SIGNING_SECRET=.+|SUPABASE_DB_PASSWORD=.+)" docs contracts systems --glob '!**/package-lock.json'
  ```

  Expected: only safe variable names/documentation examples; no live values, URLs with tokens, originals, or parsed content.

- [ ] **Step 6: Commit operations and verification**

  ```bash
  git status --short
  git add docs/operations/knowledge-parse-review.md docs/quality/knowledge-parse-review-acceptance.md docs/operations/lightrag-ai-plane.md systems/platform/.env.example docs/superpowers/evidence/2026-07-27-knowledge-parse-review-verification.md
  git commit -m "docs: add knowledge parse review operations"
  ```

---

### Task 11: Deploy and verify the hosted Supabase migration through CLI

**Files:**

- Create: `systems/platform/web/scripts/verify-knowledge-parse-review.sql`
- Modify: `docs/superpowers/evidence/2026-07-27-knowledge-parse-review-verification.md`
- Verify: `systems/platform/web/supabase/migrations/*_add_knowledge_parse_review.sql`
- Verify: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**

- Consumes: reviewed migration, clean local tests, authenticated linked CLI.
- Produces: hosted schema/migration readback, advisors, read-only lifecycle verification, and final evidence.

- [ ] **Step 1: Recheck linked history and review destructive effects**

  ```bash
  cd systems/platform/web
  supabase migration list
  git show --stat --oneline HEAD~10..HEAD
  git diff HEAD~10 -- supabase/migrations/*_add_knowledge_parse_review.sql
  ```

  Expected: no unexplained drift; no destructive changes to active mappings, originals, revisions, or audit rows.

- [ ] **Step 2: Perform a dry-run or equivalent migration preview**

  Use the exact preview/dry-run syntax reported by `supabase db push --help`.

  Expected: only the reviewed migration is pending. If the installed CLI provides no preview mechanism, record that fact and perform the migration-list/schema review required by its documented workflow before push.

- [ ] **Step 3: Push through the linked Supabase CLI**

  Use the exact syntax confirmed by Task 1:

  ```bash
  supabase db push
  ```

  Expected: the CLI reports the single knowledge parse review migration applied successfully.

- [ ] **Step 4: Read back migration, schema, privileges, and advisors**

  ```bash
  supabase migration list
  supabase db advisors
  supabase db query --linked --file scripts/verify-knowledge-parse-review.sql
  ```

  Before this step, add `scripts/verify-knowledge-parse-review.sql` through `apply_patch` with these read-only checks:

  ```sql
  select tablename, rowsecurity
  from pg_tables
  where schemaname = 'public'
    and tablename in ('knowledge_upload_batches', 'knowledge_parse_drafts')
  order by tablename;

  select enumlabel
  from pg_enum
  join pg_type on pg_type.oid = pg_enum.enumtypid
  join pg_namespace on pg_namespace.oid = pg_type.typnamespace
  where pg_namespace.nspname = 'public'
    and pg_type.typname in (
      'knowledge_review_status', 'knowledge_job_operation', 'processing_status'
    )
  order by pg_type.typname, enumsortorder;

  select routine_name, security_type
  from information_schema.routines
  where routine_schema = 'public'
    and routine_name in (
      'complete_knowledge_parse', 'save_knowledge_draft',
      'reset_knowledge_draft', 'reject_knowledge_draft',
      'reparse_knowledge_source', 'approve_knowledge_draft',
      'retry_knowledge_parse', 'retry_knowledge_index',
      'update_knowledge_job_progress'
    )
  order by routine_name;

  select schemaname, tablename, policyname, roles
  from pg_policies
  where (schemaname = 'public'
      and tablename in ('knowledge_upload_batches', 'knowledge_parse_drafts'))
     or (schemaname = 'storage' and tablename = 'objects')
  order by schemaname, tablename, policyname;

  select id, public
  from storage.buckets
  where id = 'knowledge-files';

  select count(*) as unapproved_mapping_count
  from public.knowledge_parse_drafts draft
  join public.lightrag_document_mappings mapping
    on mapping.revision_id = draft.revision_id
  where draft.review_status <> 'approved';

  select count(*) as serving_checksum_mismatch_count
  from public.knowledge_parse_drafts draft
  join public.lightrag_document_mappings mapping
    on mapping.revision_id = draft.revision_id
  where mapping.state = 'serving'
    and mapping.content_checksum is distinct from draft.final_markdown_checksum;

  select count(*) as duplicate_index_draft_count
  from (
    select draft_id
    from public.knowledge_jobs
    where operation = 'index_revision' and draft_id is not null
    group by draft_id
    having count(*) > 1
  ) duplicates;
  ```

  Expected: both tables have RLS; the bucket is private; all three count queries return `0`.

  If current CLI help uses a different linked-query flag, use the documented equivalent. Do not expose row content or object paths in shared output.

- [ ] **Step 5: Run hosted tenant/lifecycle verification**

  Execute the guarded integration suite against the explicitly confirmed hosted test target:

  ```bash
  SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-parse-review.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  ```

  Expected: cross-tenant reads/actions fail; upload → parse completion → save conflict → approve → index job lifecycle succeeds on synthetic fixtures; cleanup removes synthetic artifacts.

- [ ] **Step 6: Regenerate linked types and compare**

  Use `supabase gen types --help` syntax to write hosted types to a temporary file, then:

  ```bash
  diff -u lib/supabase/database.types.ts /tmp/knowledge-parse-review.hosted.types.ts
  ```

  Expected: no diff. A diff stops rollout until schema or committed types are reconciled.

- [ ] **Step 7: Finalize evidence and commit the verifier**

  Append redacted migration ID, advisors summary, hosted test results, type comparison, and cleanup result to the verification document.

  ```bash
  git status --short
  git add scripts/verify-knowledge-parse-review.sql docs/superpowers/evidence/2026-07-27-knowledge-parse-review-verification.md
  git commit -m "chore: verify hosted knowledge parse review lifecycle"
  ```

---

## Final Verification Checklist

- [ ] Every approved format reaches `awaiting_review` with a canonical Markdown checksum.
- [ ] Every file in a batch has an independent source, draft, status, error, and action set.
- [ ] No unapproved revision has a LightRAG mapping or adapter document row.
- [ ] Approved Markdown bytes, frozen draft checksum, and LightRAG mapping checksum are identical.
- [ ] Index retry reuses the same final Markdown and does not call parse.
- [ ] Reparse and replacement keep the old active revision serving until atomic activation.
- [ ] Original/derivative/HTML previews are short-lived, sanitized, sandboxed, and tenant-scoped.
- [ ] Macro, active content, traversal, archive bomb, malformed image, oversized PDF, and remote HTML content are rejected.
- [ ] Worker restart, lease expiry, duplicate delivery, and dependency timeout do not duplicate drafts, mappings, or index jobs.
- [ ] Coordinated delete removes document artifacts and LightRAG mappings while retaining audit records.
- [ ] Maximum batch load preserves one active heavy parse.
- [ ] Supabase migration was created, tested, pushed, read back, advised, and verified through CLI only.
- [ ] Unit, contract, integration, acceptance, security, E2E, recovery, load, typecheck, lint, and build checks pass.
