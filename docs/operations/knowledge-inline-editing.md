# Knowledge Inline Editing — Operations Runbook

The former tenant-scoped rollout and snapshot-backfill procedure is retired.
The destructive global cutover has no data-backfill, tenant fallback, or
rollback phase. All Knowledge and Web Scraping resources use the singleton
`global` space, and new snapshots use `global/<sourceId>/...` paths.

Browser roles cannot access internal resource tables or RPCs. Maintenance mode
is controlled only through the service-role cutover path.

## Verification

Run the migration and database contract suites from the web package:

```bash
cd systems/platform/web
npx supabase db reset --local --yes
npx supabase test db --local
```

Do not run historical Release A/B, inventory, snapshot-backfill, or legacy
fallback commands from older revisions of this document.
