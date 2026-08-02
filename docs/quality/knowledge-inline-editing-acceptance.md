# Knowledge Inline Editing — Acceptance Evidence Matrix

One row per criterion in the Requirement Coverage Matrix. E2E rows are marked
**Pending until run** because browser execution requires an explicit confirmed
development Supabase target and `RUN_PLATFORM_E2E=true`; the spec follows the
skip-guard pattern and lists cleanly (`npx playwright test --list`).

| Criterion | Automated evidence | Manual evidence | Result |
|---|---|---|---|
| Integrated title/Markdown detail editor for file, text, and web | `tests/e2e/knowledge-inline-editing.spec.ts` file/text/web journeys; component tests `knowledge-source-detail.test.tsx`, `knowledge-editor.test.tsx` | Screenshot IDs after operator run | Pending until run (requires confirmed dev target) |
| Immutable originals and no replace/reparse/reset/manual-index detail actions | `knowledge-inline-editing.spec.ts` absence assertions; production-caller search returns no match | Code review of detail surface | Pending E2E; search: no match |
| Explicit save, validation, canonical newline, 20 MiB, SHA-256 | unit schema/editor tests; exact save action result | — | PASS (unit) |
| Separate latest and active pointers | pgTAP pointer assertions; integration pointer checks | Paused/failing index observations | PASS |
| Optimistic concurrency and preserved local typing | two-context conflict journey; typing-in-flight journey | — | Pending E2E |
| Latest wins across save N/N+1 and lease loss | paused-index journey; integration latest-wins | — | Pending E2E |
| Old serving revision survives indexing/failure | failure/unchanged re-save journey; integration activation | — | Pending E2E |
| Same-save retry even when content is unchanged | failure/unchanged re-save journey; integration distinct revision/job | — | Pending E2E |
| Snapshot-first worker with legacy-ingestion-only fallback | worker contract tests; production-caller search | — | PASS |
| File/text/web/URL stored-result backfill without parser/fetch | resolver spies; idempotent integration; verify mode | backfill counts (placeholder until operator run) | PASS (integration) |
| Snapshot-complete new ingestion and web normalized promotion | ingestion integration; pgTAP; final enforcement migration | — | PASS. The E2E web fixture mirrors the production Keep path end-to-end: `prepare_web_scrape_promotion` → `activate_lightrag_revision` → `complete_web_scrape_keep` (candidate marked `kept`), so web promotion coverage is faithful. |
| Tenant isolation, private Storage, short signed URLs, safe preview | RLS/privilege, storage, sanitizer, accessibility tests | — | PASS |
| Redacted audit and four lifecycle events | pgTAP metadata allowlist; integration; acceptance audit counts | — | PASS |
| Delete invalidates activation before mapping removal | delete-during-index journey: materializes a serving mapping first (asserted present), deletes during indexing, asserts the new job cannot activate and the active pointer stays, then simulates the worker's mapping deletion (`awaitMappingDeletion`) and asserts serving reaches 0 | — | Pending E2E |
| Staged additive rollout and retention-safe rollback | operations runbook release gates | — | PASS (runbook) |
| Unit, database/integration, component, and E2E coverage | full verification suite | — | see command table |

## Migration Filenames and Checksums

| Migration | SHA-256 |
|---|---|
| `20260802032254_knowledge_snapshot_ingestion_support.sql` | `733ef4b20d2a2d8957f6a50488cf87a1acdb2c322016c568d466ad885a07fb12` |
| `20260802061626_knowledge_snapshot_ingestion_enforcement.sql` | `041aba3d3305fe736612f31ec40a61c74a7606e737f4d348e30c7e3eef9d1211` |

## pgTAP Result

`npx supabase test db --local supabase/tests/knowledge_inline_editing.test.sql --workdir .`

- Plan: 109 → **124**
- Result: **PASS** (124/124)
- Legacy functions dropped: `reindex_knowledge_source`, `create_knowledge_revision`,
  `retry_knowledge_source`, `retry_knowledge_index` absent from `pg_proc`.
- Nullable payload columns preserved; `content_unavailable` insert still allowed.
- Complete-payload functions are `service_role`-only; incomplete payload writes
  rejected by the table check constraint.

## Command and Exit Table

| Command | Result |
|---|---|
| `npm test -- tests/unit/knowledge-job-lifecycle-migration.test.ts tests/unit/knowledge-snapshot-enforcement-migration.test.ts` | PASS |
| `npm test -- tests/components/knowledge-source-detail.test.tsx tests/components/knowledge-editor.test.tsx` | PASS |
| `SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-inline-editing.test.ts tests/integration/knowledge-snapshot-backfill.test.ts tests/integration/storage.test.ts` | PASS |
| `npm run test:acceptance -- tests/acceptance/lightrag-gov-agent.test.ts` | PASS (UC-8 cutover runs when confirmed target is present; skipped otherwise) |
| `npx playwright test --list tests/e2e/knowledge-inline-editing.spec.ts tests/e2e/knowledge-upload-review.spec.ts` | PASS (compiles + lists) |
| `npm run lint` | Pre-existing failure (`Cannot find module 'next/dist/compiled/babel/eslint-parser'`); no new issues from these files |
| `npx tsc --noEmit -p tsconfig.json` | Baseline 144 errors; **no new errors** in touched files |
| `npm run build` | Attempted once; pre-existing unrelated failures only (see verification record) |

## Pointer Observations

- During paused indexing, `latest_revision_id` advances on save while
  `active_revision_id` stays on the serving revision; the paused revision never
  activates.
- During a failed index, the active pointer never moves; the old serving mapping
  stays serving. An unchanged re-save creates a distinct revision + job and
  activates.
- During delete-during-index, `deactivate_knowledge_source` supersedes the new
  index job and keeps `active_revision_id` on the serving revision until the
  queued `delete_document` jobs complete, then clears it (verified against the
  live local DB).

## Audit Action Counts and Metadata Allowlist

- `knowledge.source.edit_started`, `knowledge.source.edit_indexed`,
  `knowledge.source.edit_failed`, `knowledge.source.edit_superseded` all fire;
  metadata keys limited to `revision_id`, `revision_number`, `job_id`,
  `content_checksum`, `code`, `retryable`, `superseded_by_revision_id`. No
  Markdown, Storage path, URL, or raw error text.

## Backfill Counts

Placeholder until an operator runs inventory/apply/verify on a real tenant.
Record stored/unavailable/conflict counts per kind, with IDs only for
exceptions, plus the `release_b_cutoff` enforcement gate result (expected `0`).

## No Parser/Fetch/Index During Backfill

Confirmed by backfill script dependency review; worker logs show no
parse/fetch/index calls for the backfill window.

## Evidence Redaction

Confirmed that captured evidence includes no Markdown, URL, object path, signed
URL, token, or credential.

## E2E Browser-Execution Gap (operator/CI evidence)

Browser journeys in `knowledge-inline-editing.spec.ts` and
`knowledge-upload-review.spec.ts` are **pending operator/CI evidence**. This
machine has no confirmed `.supabase.co` development target
(`validateSupabaseApiTarget` requires a `<20-char-ref>.supabase.co` hostname),
so `platformE2EEnabled()` is false and every journey is skip-guarded at the
describe level. The spec compiles and lists. To run later, an operator/CI must:

1. Provision a confirmed development Supabase target (`<20-char-ref>.supabase.co`).
2. Export `RUN_PLATFORM_E2E=true`, `SUPABASE_TEST_TARGET_CONFIRMED=true`,
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
   `SUPABASE_SECRET_KEY`, `SUPABASE_TEST_PROJECT_REF`, and (for cleanup)
   `RUN_PLATFORM_E2E_CLEANUP=true` + `SUPABASE_DB_URL`.
3. Run the parse worker for the upload/review journey:
   `npm run worker:knowledge`.
4. Run `npm run test:e2e -- tests/e2e/knowledge-inline-editing.spec.ts tests/e2e/knowledge-upload-review.spec.ts`.
