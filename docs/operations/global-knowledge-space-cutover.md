# Owner-scoped Agent resource cutover

This is the operator runbook for the irreversible Knowledge, Web Scraping, and
Agent-resource cutover. The old global collection is purged before the
owner-scoped schema is applied. There is no export, backup, data backfill, or
compatibility fallback. The cutover never deletes Skill or MCP resources.

## Owner model

The resulting `knowledge_spaces` table contains one Platform Space and one
Space for each institution that first manages a resource. Knowledge, scrape
jobs/results, LightRAG mappings, Storage paths, and audit provenance retain the
same owner. Platform Admin and institution Admin are management contexts, not
interchangeable resource owners.

Storage uses only owner-preserving prefixes:

- `knowledge-files/platform/{sourceId}/...`
- `knowledge-files/{institutionId}/{sourceId}/...`
- `web-scrape-files/platform/{jobId}/...`
- `web-scrape-files/{institutionId}/{jobId}/...`

The legacy `global/` prefixes are the only prefixes this cutover may delete.

## Release sequence

1. Deploy the maintenance-aware cutover application and apply
   `20260804224546_owner_scoped_cutover_audit_purge.sql`. Do not apply the
   owner-scoped schema migration yet: its empty-table precondition is the gate
   that proves the destructive purge completed.
2. Set `OWNER_SCOPED_WORKERS_STOPPED=1` only after Knowledge and Web Scraping
   workers have been stopped. Run the phases in this order:

   ```bash
   cd systems/platform/web
   npm run resources:cutover -- --phase=preflight
   npm run resources:cutover -- --phase=remote-purge
   npm run resources:cutover -- --phase=storage-purge
   npm run resources:cutover -- --phase=database-purge
   ```

   Every command leaves the cutover state in maintenance mode. If a command
   fails, rerun the same `--phase` after resolving the reported blocker; a
   later phase cannot skip an incomplete phase.
3. Apply `20260805100000_owner_scoped_agent_resources.sql`. The migration is
   intentionally immutable and has no default or backfill for old resource
   rows. A failed precondition blocks schema application. Then apply the
   forward migrations that restore owner-scoped entry points after the purge,
   including `20260805130000_owner_scoped_mcp_idempotency.sql` (recreates the
   MCP mutation idempotency claim with the owner-scoped boundary and drops the
   surviving global-era overload).
4. Run the schema and clean gates, then opt in to the synthetic release smoke:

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

   The smoke creates Platform and institution Knowledge, MCP, Skill, and
   scrape resources; processes Knowledge to serving; retrieves it through one
   Agent; promotes a scrape result inside its job Space; deletes every smoke
   resource; and reruns zero-state checks. Activation is set only after every
   smoke assertion and cleanup succeeds.
5. Run the post-release verifier:

   ```bash
   npm run verify:owner-scoped-resources
   npm run scan:owner-scoped-resources
   ```

   The active-code scan must produce no output and exit 1; it fails on any
   leftover `GLOBAL_KNOWLEDGE_SPACE_ID`, `knowledge_space_id = "global"`,
   `spaceId: "global"`, `global/` Storage prefix, or `target_institution_id`
   in `app/components/lib/worker/scripts`. Start workers only after the
   verifier, the scan, and the acceptance suite pass.

## Fail-closed rules

Maintenance is set before preflight and remains set on any error. Active
leases, a worker that has not been explicitly stopped, an unavailable
LightRAG adapter, unknown remote responses, timeouts, a non-empty `global/`
Storage prefix, a failed audit purge, a non-empty resource table, a missing
owner-scoped schema, failed retrieval, cross-Space promotion, or incomplete
smoke cleanup blocks activation.

Remote deletion is confirmed only by a delete response that is explicitly
`deleted`, or by a follow-up `NOT_FOUND` response. A delete request that times
out or returns an unknown response is not confirmation. Remote parse jobs use
the same rule.

Database deletion clears owner pointers first and then deletes children before
parents. Relevant audit rows are removed only by the service-role cutover
procedure, and the affected audit object IDs are verified empty afterward.
No Skill/MCP table, object, audit scope, or Storage prefix is included in the
destructive purge.
