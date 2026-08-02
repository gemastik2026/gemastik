# Global Knowledge Space acceptance

The release is accepted only when all rows below have passing evidence.

| Area | Required evidence |
|---|---|
| Schema | Only `knowledge_spaces.id = 'global'`; affected tables have required global FKs and no tenant ownership columns. |
| Authorization | Platform Admin and active institution Admin can manage the same IDs; disabled users, non-admins, inactive memberships, and browser-supplied Space/institution claims fail closed. |
| Storage | Private `knowledge-files/global/` and `web-scrape-files/global/` paths, signed originals/artifacts only after server authorization, checksum and restrictive headers verified. |
| Lifecycle | Upload, parse review, Markdown edit, optimistic conflict, retry, publish, unpublish, deletion, and failure recovery pass in both portals. |
| Web Scraping | Scrape, crawl, map review, promotion, artifact download, retry, cancel, fail, delete, and global worker lease recovery pass. |
| LightRAG | Singleton Agent retrieval returns only serving global citations; stale, unknown, and cross-space references are rejected. |
| Skill Creator | Platform and workspace return the same global published source set; empty global Knowledge is a normal empty result. |
| Security | Internal queues/mappings/artifacts are unavailable to browser roles; audit metadata contains no content, secrets, signed URLs, or raw external errors. |
| Cutover | Maintenance, purge, schema, clean-state, synthetic smoke, and post-cleanup zero-state checkpoints are recorded. |
| Repository scan | No current runtime tenant Knowledge filters, legacy cutover/backfill command, compatibility fallback, or institution concurrency setting remains. |

Required commands from `systems/platform/web/`:

```bash
npx supabase db reset --local --yes
npx supabase test db --local
npm run typecheck
npm run lint
npm test
npm run test:integration
npm run verify:global-knowledge
```

Any failed command keeps activation blocked. Historical migration files and
unrelated Skills/MCP institution ownership are excluded from the runtime scan.
