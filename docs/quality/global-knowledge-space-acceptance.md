# Owner-scoped Agent resource acceptance

The release is accepted only when every row below has passing evidence. Any
failed command keeps activation blocked.

| Area | Required evidence |
|---|---|
| Schema | `knowledge_spaces` has one Platform Space, institution Spaces are owner-shaped, and no legacy `global` Space or tenant Knowledge columns remain. |
| Authorization | Platform Admin and active institution Admin manage only the owner scopes allowed by their trusted management context; browser-supplied owner claims fail closed. |
| Storage | Knowledge and scrape objects use `platform/` or the owning institution UUID; legacy `global/` prefixes are empty; Skill package storage is untouched. |
| Lifecycle | Owner-preserving Knowledge creation, parse/review, indexing, publication, unpublication, deletion, and failure recovery pass. |
| Web Scraping | Scrape, review, promotion, artifact download, retry, cancel, fail, delete, and owner-scoped lease recovery pass. |
| LightRAG | One Agent retrieves only serving mappings from the requested Space; stale, unknown, cross-Space, unknown-delete, and timeout responses fail closed. |
| Skill and MCP | Platform and institution Skill/MCP resources retain their owner and are not included in the destructive Knowledge purge. |
| Audit | Relevant legacy and synthetic smoke audit rows are removed only through the service-role immutability procedure; metadata remains sanitized. |
| Cutover | Maintenance, preflight, remote-purge, storage-purge, database-purge, schema-applied, clean-verify, and synthetic-smoke checkpoints are persisted. |
| Synthetic smoke | Platform and institution sources/MCP/Skills are created, Knowledge reaches serving, one Agent retrieves it, a scrape result is promoted in its job Space, all smoke resources are deleted, and zero-state verification passes. |
| Activation | The state is active only at `synthetic-smoke`; any failure leaves maintenance mode set. |

Required commands from `systems/platform/web/`:

```bash
npx supabase db reset --local
npx supabase test db --local
npm run typecheck
npm run lint
npm test
npm run test:integration
npm run test:acceptance
npm run verify:owner-scoped-resources
npm run scan:owner-scoped-resources
```

Run the cutover controls with `resources:cutover` as documented in the
operations runbook. Historical migration files and unrelated Agent, Skill, or
MCP institution ownership are excluded from the runtime purge.

See `docs/quality/owner-scoped-agent-resources-acceptance.md` for the complete
acceptance matrix, the seven scenarios, the active-code scan command, and the
destructive activation runbook.
