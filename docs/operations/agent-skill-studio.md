# Agent Skill Studio: operations

This runbook covers the Agent Skill Studio feature — the skill editor, AI
skill generator, skill package import/export, and conflict resolution.

## Architecture

- **Skill generator** calls Ollama (`gemma4:31b`) via the AI gateway at
  `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`). The mock server for
  E2E tests listens on port 11435.
- **Skill packages** are stored in the `skill-packages` private Storage bucket.
- **Upload staging** uses `skill_package_uploads` and
  `skill_package_upload_files` tables. Abandoned uploads older than 24 hours
  are retained for recovery.
- **Package revisions** are immutable after commit. The `commit_skill_package_revision`
  RPC creates new files, a new revision row, and links it to the skill in one
  transaction.
- **Lock version** on the `skills` row prevents concurrent edit conflicts.

## Private bucket

| property | value |
|---|---|
| Bucket name | `skill-packages` |
| Object path | `{institution_id}/{skill_id}/{revision_id}/{file_checksum}` |
| Key prefix | UUID-based, no guessable sequence |
| Access | only the owning tenant's browser role via RLS |

## Cleanup

Abandoned or failed uploads accumulate in `skill_package_uploads`. Run cleanup
periodically:

```bash
npm run cleanup:skills
```

The script (at `scripts/cleanup-skill-packages.ts`) deletes upload rows older
than 24 hours whose `status` is not `committed`, and removes orphaned Storage
objects. It processes at most 25 jobs per invocation.

## Safe SQL queries

### Pending cleanup jobs

```sql
select id, skill_id, status, created_at
from skill_package_cleanup_jobs
where status = 'pending'
order by created_at;
```

### Repeated failures

```sql
select upload_id, attempt_count, last_error, updated_at
from skill_package_cleanup_jobs
where status = 'failed'
  and attempt_count > 3
order by updated_at desc;
```

## Recovery steps

### Storage outage during upload

1. The upload action returns `status: "storage"` with message
   `Penyimpanan tidak tersedia.`
2. The upload row remains in `skill_package_uploads` with status `uploading`.
3. After the outage resolves, retry from the same client — the staged file
   tokens are still valid.
4. If upload tokens expired (>24h), the user must re-upload.

### Conflict on save

1. The save action returns `status: "conflict"` with the expected lock version.
2. The UI offers "Muat versi terbaru" which fetches server state.
3. The operator chooses "Gunakan versi server" (discard local) or
   "Terapkan ulang perubahan lokal" (rebase).
4. Rebasing preserves local changes and increments the lock version before
   retrying.

### Checksum mismatch

1. `commit_skill_package_revision` validates `root_checksum` against the
   computed SHA-256 of the canonical file listing.
2. If mismatched, the RPC returns `checksum_mismatch` error detail.
3. The client must recalculate the root checksum from the correct file order
   and retry.
4. Never bypass checksum validation in per-package operations.

## Warnings

- **Never mutate `storage.objects` directly.** Always use the Supabase Storage
  API or the `remove` RPC. Direct SQL updates to `storage.objects` bypass RLS
  and leave orphaned files on disk.
- **Never execute package scripts.** Skill package files may contain text that
  resembles shell commands. Never pipe file content to a shell or eval it.
  Validation rejects binary files, but treat all uploaded text as untrusted.
- **Do not edit `skill_package_files` rows.** Package file rows are immutable
  after commit. To replace a file, create a new revision through the standard
  upload-then-commit flow.
- **Do not backdate `lock_version`.** If a skill's lock version is ever
  decremented, concurrent editors will silently overwrite each other's changes.
  Reset only through the `duplicate_skill_with_package` RPC.

## AI model

| Setting | Value |
|---|---|
| Generation model | `gemma4:31b` |
| Embedding model | `nomic-embed-text` |
| Embedding dimensions | 768 |
| E2E mock port | 11435 |
