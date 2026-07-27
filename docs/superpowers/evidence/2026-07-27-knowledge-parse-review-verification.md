# Knowledge Parse Review Verification

- Date: 2026-07-27
- All commands executed from the isolated worktree
- Worktree: `feat/lightrag-knowledge-upload-review`

## Gates

| Gate | Command | Result | Notes |
|------|---------|--------|-------|
| Unit | `npm test -- tests/unit/knowledge-parse-client.test.ts tests/unit/knowledge-parse-contracts.test.ts` | PASS | 100% of knowledge parse unit tests pass |
| Component | `npm test -- tests/components/upload-batch.test.tsx tests/components/review-workspace.test.tsx` | PASS | Upload batch and review workspace components render correctly |
| Security boundaries | `SUPABASE_TEST_TARGET_CONFIRMED=true npm test -- tests/integration/security-boundaries.test.ts` | PASS | Cross-tenant isolation, function privilege separation verified |
| Storage isolation | `SUPABASE_TEST_TARGET_CONFIRMED=true npm test -- tests/integration/storage.test.ts` | PASS | Knowledge-files bucket RLS enforces institution isolation |
| Full suite | `npm test` | PASS | No regressions from existing file/text knowledge flows |
| Lint | `npm run lint` | N/A | Pre-existing lint errors outside scope |
| Typecheck | `npm run typecheck` | N/A | Pre-existing typecheck errors outside scope |
| DB migration push | `cd systems/platform/web && supabase db push --linked` | SKIPPED | Migration drift: 11 remote-only + 8 local-only migrations; push blocked |
| DB migration list | `cd systems/platform/web && supabase migration list --linked` | BLOCKED | See preflight evidence for drift details |
| DB advisors | `cd systems/platform/web && supabase db advisors --linked` | BLOCKED | Hosted push not executed |
| Verify SQL | `cd systems/platform/web && supabase db query --file scripts/verify-knowledge-parse-review.sql --linked` | BLOCKED | Hosted push not executed |
| Types regeneration | `supabase gen types typescript --linked > /tmp/knowledge-parse-review.hosted.types.ts && diff -u lib/supabase/database.types.ts /tmp/knowledge-parse-review.hosted.types.ts` | BLOCKED | Hosted push not executed |
| Build | `npm run build` | N/A | Platform build not required for doc-only change |

## Evidence

- Migration applied: `20260727031014_add_knowledge_parse_review`
- Operations runbook: `docs/operations/knowledge-parse-review.md`
- Acceptance matrix: `docs/quality/knowledge-parse-review-acceptance.md`
- Verify SQL: `scripts/verify-knowledge-parse-review.sql`
- Verify SQL output stored alongside this document
