# Owner-scoped Agent resource acceptance

The owner-scoped Agent resource release is accepted only when every area below
has passing evidence. Any failed command keeps activation blocked and the
cutover state in maintenance mode.

## Owner model under acceptance

- One Platform Knowledge Space and one Space per institution that first manages
  a resource.
- Knowledge, Web Scraping, LightRAG mappings, Storage prefixes, and audit
  provenance retain the same owner.
- The singleton global Agent aggregates Platform resources plus resources owned
  by active institutions; inactive institutions are absent from the runtime.
- Workspace portals never render Platform-owned resources and never render an
  owner filter or selector for institution admins.
- Administrative ownership is server-derived from the trusted management
  context; browser owner/Space/role claims fail closed.

## Acceptance matrix

| Area | Required evidence |
|---|---|
| Schema | `knowledge_spaces` has one Platform Space, institution Spaces are owner-shaped, UUID Space ids, and no legacy `global` Space or tenant owner duplicate columns remain. |
| Authorization | Platform Admin and active institution Admin manage only the owner scopes allowed by their trusted context; browser-supplied owner/Space/role claims fail closed. |
| Storage | Knowledge and scrape objects use `platform/` or the owning institution UUID; legacy `global/` prefixes are empty. |

## Storage control model

Storage authorization is enforced in two complementary layers; neither relies
on the owner-scoped Storage policies constraining `service_role`.

- Browser roles (`anon`, `authenticated`) are denied by the Storage policies
  that gate `storage.objects` for the `knowledge-files`, `web-scrape-files`,
  and `skill-packages` buckets. A browser client cannot read, upload, update,
  or mint a signed URL for an object under any owner prefix.
- `service_role` carries `BYPASSRLS` (the Supabase default), so the owner-scoped
  Storage policies do **not** constrain it. The real control for internal
  writes is app-side: every mutation RPC calls
  `private.assert_owner_storage_path(bucket, path, ...)`, which requires the
  object path to begin with the resolved owner prefix (`platform/` or the owning
  institution UUID) followed by the target object id. A `global/` path or any
  path outside the resolved owner is rejected with `OWNER_STORAGE_PATH_INVALID`
  before a row is written, and signed URLs are only issued by owner-authorized
  server routes. There is no global prefix or fallback.
| Lifecycle | Owner-preserving Knowledge creation, parse/review, indexing, publication, unpublication, deletion, and failure recovery pass. |
| Web Scraping | Scrape, review, promotion, artifact download, retry, cancel, fail, delete, and owner-scoped lease recovery pass; promotion preserves the job Space. |
| LightRAG | One Agent retrieves only serving mappings from eligible owner Spaces; stale, unknown, cross-Space, unknown-delete, and timeout responses fail closed. |
| Skill and MCP | Platform and institution Skill/MCP resources retain their owner, carry owner labels, and are not included in the destructive Knowledge purge. |
| Audit | Cross-owner Platform edits are audited with `crossOwner` metadata; metadata remains sanitized and never contains credentials, signed URLs, raw content, or external raw errors. |
| Cutover | Maintenance, preflight, remote-purge, storage-purge, database-purge, schema-applied, clean-verify, and synthetic-smoke checkpoints are persisted; any failure leaves services stopped at its checkpoint. |
| Synthetic smoke | Platform and institution sources/MCP/Skills are created, Knowledge reaches serving, one Agent retrieves it, a scrape result is promoted in its job Space, all smoke resources are deleted, and zero-state verification passes. |
| Activation | The state is active only at `synthetic-smoke`; any failure leaves maintenance mode set. |

## Seven acceptance scenarios

| # | Scenario | Automated evidence |
|---|---|---|
| SC-1 | Empty post-cutover state | `tests/acceptance/owner-scoped-agent-resources.test.ts`; pgTAP `supabase/tests/owner_scoped_agent_resources.test.sql`; `scripts/owner-scoped-resource-cutover.ts` clean-verify |
| SC-2 | Institution resources visible only in their workspace plus Platform | `getSkillCollection`/`queryKnowledgeCollection` owner-filter forcing; Platform cross-owner management RPCs |
| SC-3 | Platform resources absent from workspace but runtime-eligible | Workspace collections exclude Platform rows; `loadLiveGovAgent` aggregates Platform + active institutions |
| SC-4 | Platform cross-owner edit visible in workspace and audited | `getSkillTarget`/`canManageOwner`; `private.append_resource_audit` `crossOwner` metadata |
| SC-5 | One Agent aggregates all eligible resources | `loadLiveGovAgent` merges Platform and active-institution skills, tools, and serving Knowledge |
| SC-6 | Disable/reactivate removes/restores runtime and selectors | Runtime eligibility filters inactive institutions; owner-filter options empty for institution admins |
| SC-7 | Scraping promotion preserves job Space | Promotion RPCs resolve the candidate/job Space; scrape collections scope to the institution Space |

Evidence excludes credentials, signed URLs, raw content, and external raw errors.

## Verification gate

Run from `systems/platform/web`:

```bash
npx supabase db reset --local
npx supabase test db --local
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run test:acceptance
npm run test:e2e
npm run verify:owner-scoped-resources
npm run resources:cutover -- --phase=clean-verify
```

Integration and E2E suites are environment-gated: they exercise the full stack
only when a hosted Supabase target is confirmed. The `npm test` baseline carries
known pre-existing failures in skill-creator-pages, skill-revision-service, and
global-knowledge-authorization that exist at the base commit and are not part of
this release's scope.

## Active-code scan

The active-code scan must produce no output and exit 1. It fails on any leftover
`GLOBAL_KNOWLEDGE_SPACE_ID`, `knowledge_space_id = "global"`, `spaceId:
"global"`, `global/` Storage prefix, or `target_institution_id` in
`app/components/lib/worker/scripts`. Immutable migration history and historical
evidence are excluded.

```bash
cd systems/platform/web
rg -n -e 'GLOBAL_KNOWLEDGE_SPACE_ID' -e 'knowledge_space_id[[:space:]]*=[[:space:]]*["'\"'\"']global["'\"'\"']' -e 'spaceId:[[:space:]]*["'"'"']global["'"'"']' -e 'global/' -e 'target_institution_id' app components lib worker scripts
```

Expected result: no output and exit status 1.

## Activation runbook (destructive)

Activation is the human gate after this release is verified. The cutover is
destructive and has **no application backup**: all legacy Knowledge and Web
Scraping rows, Storage objects under the `global/` prefix, and relevant audit
rows are deleted before the owner-scoped schema applies. Skills and MCP
resources are never deleted.

1. Stop the Knowledge and Web Scraping workers and put the platform into the
   maintenance stop before any purge. Set `OWNER_SCOPED_WORKERS_STOPPED=1` only
   after the workers are confirmed stopped.
2. Apply `20260804224546_owner_scoped_cutover_audit_purge.sql`. Do **not** apply
   the owner-scoped schema migration yet; its empty-table precondition is the
   gate that proves the destructive purge completed.
3. Run the purge phases in order; every command leaves the cutover state in
   maintenance mode:

   ```bash
   cd systems/platform/web
   npm run resources:cutover -- --phase=preflight
   npm run resources:cutover -- --phase=remote-purge
   npm run resources:cutover -- --phase=storage-purge
   npm run resources:cutover -- --phase=database-purge
   ```

4. Apply `20260805100000_owner_scoped_agent_resources.sql`, then the forward
   migrations that restore owner-scoped entry points, including
   `20260805130000_owner_scoped_mcp_idempotency.sql`.
5. Run the schema and clean gates, then opt in to the synthetic release smoke:

   ```bash
   npm run resources:cutover -- --phase=schema-applied
   npm run resources:cutover -- --phase=clean-verify
   OWNER_SCOPED_SYNTHETIC_SMOKE=1 \
   OWNER_SCOPED_SMOKE_PLATFORM_ACTOR_ID=... \
   OWNER_SCOPED_SMOKE_INSTITUTION_ACTOR_ID=... \
   OWNER_SCOPED_SMOKE_INSTITUTION_ID=... \
   OWNER_SCOPED_SMOKE_INSTITUTION_SLUG=... \
   npm run resources:cutover -- --phase=synthetic-smoke
   ```

   Activation is set only after every smoke assertion and cleanup succeeds.
6. Rerun the post-release verifier and the full acceptance gate before starting
   workers:

   ```bash
   npm run verify:owner-scoped-resources
   npm run test:acceptance
   ```

### Failed-phase behavior

- Any failure leaves the cutover state in maintenance mode at the failed phase's
  checkpoint and services stopped at that checkpoint.
- Resolve the reported blocker and rerun the exact `--phase`; a later phase
  cannot skip an incomplete phase.
- Remote deletion is confirmed only by an explicit `deleted` response or a
  follow-up `NOT_FOUND`; timeouts and unknown responses are not confirmation.
- The active-code scan, database tables, Storage prefixes, and audit rows must
  all be clean before activation; any single red item blocks activation.
