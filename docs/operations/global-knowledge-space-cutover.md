# Global Knowledge Space cutover

This is the operator runbook for the irreversible Knowledge/Web Scraping
cutover. The collection is empty after cutover and all new objects use the
`global` space. Existing rows, owned Storage objects, and remote LightRAG
documents are deleted; no export, backup, data backfill, or compatibility
fallback is created.

## Release sequence

1. Deploy the maintenance-aware application and apply
   `20260804100000_knowledge_cutover_control.sql`.
2. Set `knowledge_cutover_state` to `maintenance`; verify Knowledge and
   Web Scraping mutations and worker claims fail closed.
3. Stop both workers and verify there are no active leases.
4. Run the preflight, remote purge, Storage purge, and database purge phases:

   ```bash
   cd systems/platform/web
   npm run knowledge:cutover -- --phase=preflight
   npm run knowledge:cutover -- --phase=remote-purge
   npm run knowledge:cutover -- --phase=storage-purge
   npm run knowledge:cutover -- --phase=database-purge
   ```

5. Apply `20260804110000_global_knowledge_space.sql`, regenerate database
   types, and deploy only the global-aware application and workers.
6. Run `npm run verify:global-knowledge`. It must report the seeded singleton
   Space, empty queues/tables/audit scope, empty private buckets, and the
   `synthetic-smoke` checkpoint.
7. Run the complete local/CI acceptance suite. Start workers only after it
   passes; clear maintenance mode only after the synthetic upload → parse →
   review → index → publish → retrieve/citation smoke succeeds.
8. Delete the synthetic source through the supported lifecycle and rerun the
   zero-state verifier for its source, revisions, mappings, and Storage paths.

## Fail-closed rules

Remote deletion is confirmed only by a successful delete followed by a
`NOT_FOUND` lookup (or an explicit confirmed delete response). Timeouts,
unknown responses, active leases, failed purges, non-empty prefixes, missing
global schema, audit failures, and runtime code-scan matches block activation.
The checkpoint records the failed phase and the mode remains `maintenance`.

## Runtime contract

The only namespace is `global`; Storage paths are
`knowledge-files/global/{sourceId}/...` and
`web-scrape-files/global/{jobId}/...`. Platform Admin and active institution
Admin are authorization contexts, not resource owners. Their portal is kept
only for links and sanitized immutable audit provenance. Published sources are
served by the singleton Agent to every portal.

