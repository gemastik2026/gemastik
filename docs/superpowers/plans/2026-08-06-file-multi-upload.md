# Unified File Multi-Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox ('- [ ]') syntax for tracking.

**Goal:** Make the existing File tab accept one or many knowledge files, remove the Batch tab and UI component, and preserve the server-side batch pipeline for multi-file processing.

**Architecture:** AddSourceForm owns the File picker, batch validation, and multi-file result state. Its file payload becomes { kind: "file"; title: string; files: File[] }; one file is routed to createFileSource, while multiple files are routed to createFileBatch. Both management portals share the same routing behavior, while knowledge_upload_batches remains an internal server model.

**Tech Stack:** Next.js 16, React 19, TypeScript, Vitest, Testing Library, existing validateKnowledgeBatch and KnowledgeBatchResult contracts.

## Global Constraints

- The File tab accepts the existing approved formats: PDF, TXT, Markdown, HTML, PNG, JPG, WEBP, DOCX, XLSX, and PPTX.
- The upload limit remains 20 files, 20 MiB per file, and 100 MiB total per upload.
- A single selected file uses the entered source title.
- Multiple selected files use each filename, without its extension, as the source title.
- The Batch tab and UploadBatch UI component are removed.
- Server-side knowledge_upload_batches, batch RPCs, batch detail pages, and parsing lifecycle remain unchanged.
- No changes are made to text sources, Web Scraping, database migrations, or upload limits.
- Follow the repository's existing TypeScript, Tailwind, Testing Library, and Vitest patterns.

---

## Task 1: Lock the unified File contract with failing tests

**Files:**
- Modify: systems/platform/web/tests/components/add-source-form.test.tsx
- Create: systems/platform/web/tests/unit/knowledge-source-upload-actions.test.ts

**Interfaces:**
- The component test will consume the current AddSourceForm and describe the new files: File[] payload.
- The action test will consume the existing platform server action with mocked auth, context, service, batch, cache, and revalidation ports.
- These tests produce the contract that the UI and both portal actions must satisfy in later tasks.

- [ ] **Step 1: Replace the obsolete Batch-tab expectation and add the File-tab contract tests**

Update the existing extension test to also assert multiple and the multi-file helper text. Replace the test that expects a Batch tab with:

~~~~tsx
it("offers File and Teks tabs but no Batch tab", () => {
  render(<AddSourceForm onSubmit={vi.fn()} />);
  expect(screen.getByRole("tab", { name: "File" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Teks" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Batch" })).not.toBeInTheDocument();
});
~~~~

Add a single-file payload test:

~~~~tsx
it("submits one selected file in the files payload and keeps its custom title", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(<AddSourceForm onSubmit={onSubmit} />);
  const file = new File(["x"], "sop.pdf", { type: "application/pdf" });

  await user.type(screen.getByLabelText("Judul sumber"), "SOP Pelayanan");
  await user.upload(screen.getByLabelText("File sumber"), file);
  await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));

  expect(onSubmit).toHaveBeenCalledWith({
    kind: "file",
    title: "SOP Pelayanan",
    files: [file],
  });
});
~~~~

Add a multi-file payload and result test:

~~~~tsx
it("submits multiple File-tab selections together and renders the result", async () => {
  const user = userEvent.setup();
  const files = [
    new File(["a"], "pertama.pdf", { type: "application/pdf" }),
    new File(["b"], "kedua.txt", { type: "text/plain" }),
  ];
  const onSubmit = vi.fn().mockResolvedValue({
    batchId: "batch-1",
    files: [
      { name: "pertama.pdf", sourceId: "source-1" },
      { name: "kedua.txt", error: "Gagal parse." },
    ],
  });
  render(<AddSourceForm onSubmit={onSubmit} />);

  await user.upload(screen.getByLabelText("File sumber"), files);
  await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));

  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    kind: "file",
    files,
  }));
  expect(await screen.findByText(/1 file berhasil diunggah/)).toBeInTheDocument();
  expect(screen.getByText(/1 file gagal/)).toBeInTheDocument();
  expect(screen.getByText("kedua.txt: Gagal parse.")).toBeInTheDocument();
});
~~~~

Add a mixed-invalid-selection test that uploads a valid PDF and an .exe, clicks Tambahkan sumber, asserts the per-file format error, and asserts onSubmit was not called.

- [ ] **Step 2: Add failing action-routing tests**

Create the unit test with Vitest mocks for:

- @/lib/auth/access;
- @/lib/knowledge/context;
- @/lib/knowledge/service;
- @/lib/knowledge/batches;
- @/lib/resources/cache; and
- next/cache.

The test should call the platform addSourceAction with a file payload and assert
that a one-file payload calls createFileSource with { context, title, file },
while a two-file payload calls createFileBatch with { context, files } and
returns its KnowledgeBatchResult. Assert that the opposite operation is not
called in each case.

- [ ] **Step 3: Run the focused tests and verify they fail for the missing feature**

Run:

~~~~bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/add-source-form.test.tsx \
  tests/unit/knowledge-source-upload-actions.test.ts
~~~~

Expected: FAIL because the current File input is single-file, the Batch tab is
still present, the payload still uses file instead of files, and the server
action still has no multi-file branch. Fix only test typos if the failure is
unrelated to those missing behaviors.

- [ ] **Step 4: Commit the red contract tests**

~~~~bash
git add systems/platform/web/tests/components/add-source-form.test.tsx \
  systems/platform/web/tests/unit/knowledge-source-upload-actions.test.ts
git commit -m "test: define unified knowledge file upload contract"
~~~~

## Task 2: Implement the unified File uploader

**Files:**
- Modify: systems/platform/web/components/knowledge/add-source-form.tsx
- Delete: systems/platform/web/components/knowledge/upload-batch.tsx
- Delete: systems/platform/web/tests/components/upload-batch.test.tsx

**Interfaces:**
- AddSourceInput produces { kind: "file"; title: string; files: File[] } for file uploads.
- AddSourceForm.onSubmit accepts a synchronous or asynchronous KnowledgeBatchResult | void.
- validateKnowledgeBatch remains the single client-side validator for one- and multi-file selections.

- [ ] **Step 1: Change the file input type and local state**

In add-source-form.tsx:

~~~~tsx
export type AddSourceInput =
  | { kind: "file"; title: string; files: File[] }
  | { kind: "text"; title: string; text: string };
~~~~

Remove the UploadBatch import and the onBatchSubmit prop. Import
KNOWLEDGE_UPLOAD_ACCEPT and validateKnowledgeBatch. Add state for
perFileErrors: Array<{ name: string; error: string }> and
result: KnowledgeBatchResult | null, and keep the file input ref as a single
HTMLInputElement whose files property is converted with Array.from.

- [ ] **Step 2: Implement File-tab selection and submit validation**

Use a handleFileChange function that runs validateKnowledgeBatch on all selected
files, clears stale errors for a valid selection, and stores returned per-file
errors for an invalid selection. In submit, reject an empty list with
Pilih minimal 1 file., validate the full list, and create:

~~~~tsx
payload = {
  kind: "file",
  title: currentTitle,
  files: selectedFiles,
};
~~~~

Preserve the existing text-source parsing and sanitization path. After a
successful callback, clear the input value. If the callback returns an object
with a files array, store it as KnowledgeBatchResult; if it throws, show
Sumber tidak dapat ditambahkan.

- [ ] **Step 3: Replace the tab content and result UI**

Render only File and Teks triggers. The File input must include:

~~~~tsx
type="file"
multiple
accept={KNOWLEDGE_UPLOAD_ACCEPT}
~~~~

Use helper text containing the unchanged limits and the copy that multiple
file titles follow filenames. Render the existing text tab unchanged. Add the
multi-file result view with success count, optional failure count, per-file
errors, and an Unggah lagi outline button that clears result.

Keep the shared Tambahkan sumber button and delete-source dialog. Do not render
a Batch-specific submit button or a Batch-specific tab.

- [ ] **Step 4: Remove the obsolete component and tests**

Delete upload-batch.tsx and its standalone test after the new integrated tests
are in place. Confirm no import or JSX reference remains with:

~~~~bash
rg -n "UploadBatch|onBatchSubmit|value=\"batch\"|name: \"Batch\"" \
  systems/platform/web/components systems/platform/web/tests \
  systems/platform/web/app
~~~~

- [ ] **Step 5: Run the focused component test and verify it passes**

Run:

~~~~bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/add-source-form.test.tsx
~~~~

Expected: PASS for the File/Teks-only tabs, single-file payload, multi-file
payload/result, existing text behavior, size validation, status text, and
delete-dialog focus behavior.

- [ ] **Step 6: Commit the uploader implementation**

~~~~bash
git add systems/platform/web/components/knowledge/add-source-form.tsx \
  systems/platform/web/components/knowledge/upload-batch.tsx \
  systems/platform/web/tests/components/add-source-form.test.tsx \
  systems/platform/web/tests/components/upload-batch.test.tsx
git commit -m "feat: unify knowledge multi-file upload in File tab"
~~~~

## Task 3: Route both management portals through the unified callback

**Files:**
- Modify: systems/platform/web/components/knowledge/add-source-surface.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx
- Test: systems/platform/web/tests/unit/knowledge-source-upload-actions.test.ts

**Interfaces:**
- Both addSourceAction functions consume the new AddSourceInput.file.files payload.
- AddSourceSurface exposes only onSubmit.
- The platform and workspace actions return KnowledgeBatchResult for multi-file uploads and keep the one-file action result unused.

- [ ] **Step 1: Make the action-routing tests pass with the smallest shared behavior**

Update the platform action so its file branch is:

~~~~ts
if (input.kind === "file") {
  if (input.files.length === 1) {
    await createFileSource({ context: trusted, title: input.title, file: input.files[0]! });
  } else {
    const batch = await createFileBatch({ context: trusted, files: input.files });
    await refresh(trusted);
    return batch;
  }
} else {
  await createTextSource({ context: trusted, title: input.title, text: input.text });
}
await refresh(trusted);
~~~~

Apply the same routing to the workspace action using its workspace context and
refresh function. Keep the server-side validation in createFileBatch; do not
duplicate size, MIME, or file-count rules in the actions.

- [ ] **Step 2: Remove the separate batch callback from the surface and page**

In add-source-surface.tsx, remove the KnowledgeBatchResult import,
onBatchSubmit prop, and both onBatchSubmit JSX props. In the workspace
knowledge page, import only addSourceAction and pass only
onSubmit={addSourceAction.bind(null, institutionSlug)}.

- [ ] **Step 3: Run the action and component tests**

Run:

~~~~bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/knowledge-source-upload-actions.test.ts \
  tests/components/add-source-form.test.tsx
~~~~

Expected: PASS, including single-file service routing, multi-file batch
routing, return of the batch result, and both File-tab UI flows.

- [ ] **Step 4: Commit the portal wiring**

~~~~bash
git add systems/platform/web/components/knowledge/add-source-surface.tsx \
  'systems/platform/web/app/(management)/platform/knowledge/actions.ts' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx' \
  systems/platform/web/tests/unit/knowledge-source-upload-actions.test.ts
git commit -m "refactor: route source file uploads through one callback"
~~~~

## Task 4: Full verification and handoff

**Files:**
- Modify only if verification exposes a regression in the changed files.

**Interfaces:**
- The final branch contains the approved design commit and the implementation commits.
- No tracked reference to the removed Batch UI remains.

- [ ] **Step 1: Check the complete diff and repository state**

Run:

~~~~bash
git status --short
git diff main...HEAD --check
git diff --stat main...HEAD
rg -n "UploadBatch|onBatchSubmit|value=\"batch\"" \
  systems/platform/web/components systems/platform/web/tests \
  systems/platform/web/app
~~~~

Expected: only the intended design, form, action, page, surface, and test
changes are present; the final rg command returns no matches.

- [ ] **Step 2: Run focused knowledge tests**

~~~~bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/add-source-form.test.tsx \
  tests/components/knowledge-batch-detail.test.tsx \
  tests/unit/knowledge-schema.test.ts
~~~~

Expected: PASS. The existing baseline failures in unrelated skill-creator,
publication, and shell components are not part of this feature.

- [ ] **Step 3: Run Platform typecheck and lint**

~~~~bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
~~~~

Expected: both commands pass without new errors in the changed files.

- [ ] **Step 4: Review the final diff against the design**

Confirm that:

- the UI exposes File and Teks only;
- the File input has multiple;
- one file preserves the entered title;
- multiple files return the existing batch result shape;
- internal batch persistence and detail routes are untouched; and
- the main checkout remains unchanged because all work is under
  .worktrees/file-multi-upload.

- [ ] **Step 5: Commit any verification-only fix and report the worktree**

If a changed-file verification fix is necessary:

~~~~bash
git add <changed-files>
git commit -m "fix: address multi-file upload verification feedback"
~~~~

Report the worktree path, branch name, commit list, focused test result, and
any pre-existing baseline failures separately from feature verification.

