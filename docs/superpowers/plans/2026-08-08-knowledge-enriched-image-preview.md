# Enriched Knowledge Image Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reparse image knowledge sources with the full visual-enrichment pipeline, expose the enriched Markdown to the indexed Knowledge Item detail page, and verify the existing PPID image end to end.

**Architecture:** The original image remains in private knowledge storage. The knowledge worker explicitly requests the `knowledge` parse profile, stores the enriched Markdown as the approved/final artifact, and indexes those exact bytes. The detail service reads a bounded text artifact from `knowledge_indexed_documents` server-side, while the detail component renders the enriched Markdown and links to the original image.

**Tech Stack:** Next.js 16, React 19, TypeScript, Supabase Storage, Vitest, Playwright CLI, Python FastAPI AI plane, MinerU hybrid/VLM parser.

## Global Constraints

- Preserve the original image and the currently published revision until the replacement revision is ready.
- Never expose Supabase service keys or signed storage URLs in logs or UI data models.
- Only download text/Markdown indexed artifacts for the admin preview; never render binary image bytes as text.
- Keep the preview bounded to the existing 1,000-character detail limit.
- Keep the existing owner-scoped knowledge-space and publication lifecycle boundaries.

---

### Task 1: Make the knowledge parser profile explicit

**Files:**
- Modify: `systems/platform/web/worker/knowledge-worker.ts` in `processParseJob`
- Test: `systems/platform/web/tests/unit/knowledge-worker-parse-profile.test.ts`

**Interfaces:**
- Consumes: existing `LightRagParseClient.createParseJob` metadata and worker parse job state.
- Produces: every knowledge file parse request includes `parseProfile: "knowledge"`; chat attachment parsing remains unchanged.

- [ ] **Step 1: Write the failing test**

Add a focused worker-level test fixture that captures the metadata passed to `createParseJob` for a file parse and asserts:

```ts
expect(createParseJob).toHaveBeenCalledWith(
  expect.any(String),
  expect.objectContaining({ parseProfile: "knowledge" }),
  expect.any(Uint8Array),
  expect.any(String),
  expect.anything(),
);
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/knowledge-worker-parse-profile.test.ts
```

Expected: FAIL because the current metadata omits `parseProfile`.

- [ ] **Step 3: Write the minimal implementation**

Add `parseProfile: "knowledge"` to the metadata object in
`KnowledgeWorker.processParseJob` immediately beside `inputChecksum`. Do not
change the attachment worker or the AI-plane default.

- [ ] **Step 4: Run the focused test**

Run the same Vitest command and expect the test file to pass with zero failures.

- [ ] **Step 5: Commit the focused change**

```bash
git add systems/platform/web/worker/knowledge-worker.ts systems/platform/web/tests/unit/knowledge-worker-parse-profile.test.ts
git commit -m "fix: request knowledge parser profile for file sources"
```

### Task 2: Load the indexed enriched artifact for item details

**Files:**
- Modify: `systems/platform/web/lib/knowledge/service.ts` near `getKnowledgeItemDetail`
- Test: `systems/platform/web/tests/unit/knowledge-service.test.ts`

**Interfaces:**
- Consumes: `knowledge_indexed_documents.artifact_storage_key`, `artifact_media_type`, and existing `knowledge_sources.content_text`.
- Produces: `KnowledgeItemDetailView.preview` containing bounded enriched Markdown for file items, with a compatibility fallback for text/web items.

- [ ] **Step 1: Write the failing service test**

Extend the Supabase test double with a Storage download stub and add a test for a published `file` source whose `content_text` is null:

```ts
const enriched = "# Hasil visual\\n\\n> Visual: diagram alur PPID dari kiri ke kanan.";
expect(view.preview).toEqual({ mediaType: "text/markdown", text: enriched });
expect(download).toHaveBeenCalledWith("institution/source/indexed/revision/enriched.md");
```

Also assert that a binary `image/png` indexed artifact is ignored rather than decoded into the preview.

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/knowledge-service.test.ts
```

Expected: FAIL because `getKnowledgeItemDetail` currently never reads Storage and returns an empty preview for image sources.

- [ ] **Step 3: Implement bounded artifact retrieval**

Add a server-only helper in `service.ts` that:

1. accepts the indexed document row;
2. returns an empty string unless `artifact_media_type` is `text/markdown` or `text/plain` and a storage key exists;
3. downloads from `knowledge-files` using the already-authorized admin client;
4. decodes UTF-8 and truncates through `safePreview` at `DETAIL_PREVIEW_LIMIT`;
5. catches Storage errors and returns an empty string.

Select `artifact_storage_key` in the indexed-document query. Prefer the
artifact text for the detail preview, then web provenance excerpt, then
`knowledge_sources.content_text`.

- [ ] **Step 4: Run the service tests**

Run the same Vitest command and expect all tests in the file to pass.

- [ ] **Step 5: Commit the retrieval change**

```bash
git add systems/platform/web/lib/knowledge/service.ts systems/platform/web/tests/unit/knowledge-service.test.ts
git commit -m "feat: expose enriched knowledge artifacts in item details"
```

### Task 3: Render enriched Markdown and link the original file

**Files:**
- Modify: `systems/platform/web/components/knowledge/knowledge-item-detail.tsx`
- Test: `systems/platform/web/tests/components/knowledge-item-detail.test.tsx`

**Interfaces:**
- Consumes: `KnowledgeItemDetailView.preview` and `item.kind`.
- Produces: an accessible `Hasil parser & deskripsi visual` card, rendered Markdown, expandable raw Markdown, and a file-source original link.

- [ ] **Step 1: Write the failing component test**

Add a `file` item fixture with enriched Markdown and assert:

```ts
expect(screen.getByText("Hasil parser & deskripsi visual")).toBeInTheDocument();
expect(screen.getByText(/diagram alur PPID/)).toBeInTheDocument();
expect(screen.getByRole("link", { name: "Lihat file asli" }))
  .toHaveAttribute("href", "/workspace/acme/knowledge/source-1/original");
```

Assert that an empty preview shows a bounded explanatory empty state instead of
silently omitting the result card for a file item.

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/knowledge-item-detail.test.tsx
```

Expected: FAIL because the current component has no enriched-result card or original-file link.

- [ ] **Step 3: Implement the UI**

Use the existing `MarkdownPreview` component for the rendered result. Keep a
`details` element with a `pre` block labelled `Markdown mentah` so the exact
parser output remains inspectable. Add the original link for `file` items and
an empty-state card labelled `Hasil parser & deskripsi visual` when the file
has no preview text.

- [ ] **Step 4: Run component tests**

Run the same Vitest command and expect all tests to pass.

- [ ] **Step 5: Commit the UI change**

```bash
git add systems/platform/web/components/knowledge/knowledge-item-detail.tsx systems/platform/web/tests/components/knowledge-item-detail.test.tsx
git commit -m "feat: show enriched parser output on knowledge details"
```

### Task 4: Reprocess and publish the PPID image with visual enrichment

**Files:**
- Operate on the existing source `667c3577-a915-4bd8-875d-507a7e788f20` through the authenticated PPID workspace and existing knowledge lifecycle RPCs.
- Verify: Supabase source/revision/artifact rows, AI-plane parse manifest, and Storage artifact bytes.

**Interfaces:**
- Consumes: the existing original PNG and owner-scoped PPID knowledge space.
- Produces: a new indexed and published revision whose parser manifest reports at least one visual description and whose Markdown contains a visual/diagram description.

- [ ] **Step 1: Snapshot current state**

Record the current active revision, original storage path, checksum, and
publication state. Confirm the source is still the only active PPID item.

- [ ] **Step 2: Create a new parse revision**

Use the existing owner-scoped file/reparse lifecycle to create a new draft and
parse job from the original PNG. Ensure the parse metadata includes
`parseProfile: "knowledge"` and wait for the full MinerU hybrid/VLM job to
reach `completed`.

- [ ] **Step 3: Verify the enriched parse output before approval**

Read the manifest and Markdown artifact. Require:

```text
status = completed
statistics.visualDescriptionCount >= 1
Markdown contains a visual/diagram description and PPID OCR text
```

If the live AI plane still returns `PROCESSING_FAILED`, inspect its readiness
and worker logs, correct the deployment/configuration mismatch, and rerun the
same parse job with the knowledge profile. Do not substitute `chat-fast`.

- [ ] **Step 4: Approve, index, and publish the new revision**

Approve the enriched draft, run isolated indexing, then publish the revision.
Confirm the old revision is no longer active only after the new revision is
ready and the publication job completes.

- [ ] **Step 5: Verify Storage and index consistency**

Confirm the original object remains `image/png`, the final/indexed artifact is
`text/markdown`, checksums match, and the indexed Markdown is the enriched
content used by the detail preview.

### Task 5: Run full verification and browser smoke checks

**Files:**
- Verify: modified TypeScript/Python files, current PPID UI, and repository diff.

- [ ] **Step 1: Run focused web tests**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/knowledge-worker-parse-profile.test.ts tests/unit/knowledge-service.test.ts tests/components/knowledge-item-detail.test.tsx tests/unit/lightrag-keys.test.ts tests/unit/knowledge-job-lifecycle-migration.test.ts
```

- [ ] **Step 2: Run AI-plane parser tests**

```bash
python -m pytest systems/ai-plane/tests/unit/test_parse_jobs.py systems/ai-plane/tests/unit/test_config.py
```

- [ ] **Step 3: Run typecheck and repository hygiene checks**

```bash
npm run typecheck --workspace @gemastik/platform-web
git diff --check
```

- [ ] **Step 4: Verify the authenticated browser view**

Open `/workspace/ppid/knowledge/<sourceId>` and assert the page contains the
enriched preview heading, OCR text, visual description text, and `Lihat file
asli`. Open `/original` and verify the PNG title/dimensions. Reopen the
Knowledge list and Scrape Jobs list to confirm exactly one File item and no old
web scrape job.

- [ ] **Step 5: Report evidence**

Report the new revision ID, visual-description statistic, test counts, and the
two verified local URLs without exposing signed URLs or credentials.
