# Large Chat Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow a MinerU-supported chat document such as the 49.2 MB PDF in the reported failure to upload through the full attachment pipeline.

**Architecture:** Keep the existing signed Supabase Storage upload flow, but define one shared 50 MiB attachment limit used by upload-intent validation and byte inspection. Add a Supabase migration that raises the staging and final attachment bucket limits to the same value, and return structured client-visible errors for upload-intent validation failures.

**Tech Stack:** Next.js App Router, TypeScript, Vitest, Supabase Storage migrations.

## Global Constraints

- Chat documents remain limited to formats supported by the existing MinerU parse pipeline.
- The 50 MiB limit applies per attachment; existing attachment-count and archive-safety limits remain unchanged.
- The upload flow must continue using private buckets and short-lived signed upload URLs.

### Task 1: Add a failing regression test for the reported size

**Files:**
- Modify: `systems/platform/web/tests/unit/attachment-service.test.ts`
- Modify: `systems/platform/web/tests/security/attachment-upload-security.test.ts`

**Interfaces:**
- Consumes the existing `AttachmentServiceImpl.createUploadIntent()` and `inspectAttachment()` behavior.
- Produces regression coverage proving a 49.2 MB declared/actual PDF is accepted by size validation.

- [x] **Step 1: Write the failing tests**

  Add one service test that calls `createUploadIntent()` with `49.2 * 1024 * 1024` bytes and asserts that it returns the signed URL. Add one inspection test with a valid PDF-shaped byte array padded to 49.2 MiB and assert that size validation does not throw.

- [x] **Step 2: Run the focused tests and verify they fail**

  Run `npm run test --workspace @gemastik/platform-web -- tests/unit/attachment-service.test.ts tests/security/attachment-upload-security.test.ts`.

  Expected result: the new cases fail with `FILE_TOO_LARGE`, while unrelated existing cases remain green.

### Task 2: Centralize and raise the attachment limit

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/limits.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/inspection.ts`

**Interfaces:**
- Produces `MAX_ATTACHMENT_FILE_BYTES = 50 * 1024 * 1024` as the single application limit.
- Existing service and inspection callers consume the shared constant without changing their public APIs.

- [x] **Step 1: Implement the smallest production change**

  Export the shared constant from `limits.ts`, import it in service and inspection, and replace both duplicated 20 MiB checks/messages with the shared 50 MiB limit.

- [x] **Step 2: Run the focused tests and verify they pass**

  Run `npm run test --workspace @gemastik/platform-web -- tests/unit/attachment-service.test.ts tests/security/attachment-upload-security.test.ts`.

  Expected result: the new 49.2 MB cases and existing security cases pass.

### Task 3: Align Supabase Storage and client-facing errors

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260806192250_raise_chat_attachment_limit.sql`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/route.ts`

**Interfaces:**
- Migration raises `agent-attachments`, `attachments-staging`, and `attachments` to 50 MiB while keeping them private.
- Upload-intent API maps `AttachmentInspectionError` to a JSON error and a 413 response; the client preserves the structured code instead of showing only `CREATE_UPLOAD_INTENT_FAILED`.

- [x] **Step 1: Add the failing API/error regression test**

  Extend the attachment route/service coverage so a rejected upload intent produces `{ error: "FILE_TOO_LARGE" }` with HTTP 413, and the client error includes that code.

- [x] **Step 2: Run the regression test and verify it fails**

  Run the relevant route/client test file with Vitest and confirm the current unhandled service error/fallback code fails the new assertion.

- [x] **Step 3: Implement the API mapping and migration**

  Catch `AttachmentInspectionError` in the upload-intent route, return its safe code, and add the idempotent bucket update migration. Keep unexpected errors as generic server failures.

- [x] **Step 4: Run the API regression test and verify it passes**

  Run the focused route/client tests and confirm structured `FILE_TOO_LARGE` handling passes.

### Task 4: Verify the full upload path and integrate

**Files:**
- Modify: `docs/superpowers/specs/2026-07-29-agent-skills-api-design.md` if the documented per-file limit remains stale.
- Modify: `docs/superpowers/specs/2026-08-06-file-multi-upload-design.md` to keep the multi-upload limit documentation in sync.

- [x] **Step 1: Apply the migration to the linked Supabase project**

  Use the repository's Supabase CLI workflow to push the new migration, then query all three attachment buckets and confirm `file_size_limit = 52428800` and `public = false`.

- [x] **Step 2: Run verification**

  Run the focused Vitest suite, platform typecheck, full platform tests, and a Playwright upload smoke test with a generated valid PDF over 20 MiB and under 50 MiB.

- [ ] **Step 3: Review, commit, merge, and push**

  Check `git diff --check`, commit the worktree, fast-forward local `main`, rerun the merged verification, and push `main` without force.
