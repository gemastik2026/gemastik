# Global Knowledge Space Clean-Cut Design

**Date:** 2026-08-04  
**Status:** Approved for implementation planning  
**Scope:** `systems/platform/web`, its Supabase schema and Storage, the Knowledge and Scraping workers, and the LightRAG Knowledge lifecycle

## Summary

All Knowledge becomes one global collection. Platform Admins and active institution admins can manage the same sources, and every Agent uses every published global source automatically. The platform gains `/platform/knowledge`, while the existing `/workspace/{institutionSlug}/knowledge` routes remain as alternate entry points to the same data.

The cutover is intentionally destructive and has no compatibility period. All existing Knowledge, Web Scraping state, related Storage objects, and remote Knowledge documents are permanently deleted. The new global collection starts empty. The implementation must not contain dual reads, tenant fallbacks, feature flags, legacy path support, or data backfill.

## Goals

1. Provide one first-class global Knowledge Space rather than institution-owned Knowledge.
2. Give Platform Admins and active institution admins equivalent management capabilities.
3. Expose the same collection and lifecycle through platform and workspace routes.
4. Make every published source automatically available to every Agent.
5. Convert file intake, parsing, review, indexing, publication, retrieval, citation projection, and Web Scraping to the global scope.
6. Remove the old tenant boundary in a single clean cut and start with an empty collection.
7. Preserve the existing safety properties for file validation, sanitization, checksums, optimistic concurrency, audit, and asynchronous recovery.

## Non-goals

- Preserving, exporting, backing up, migrating, or restoring old Knowledge data.
- Preserving old Knowledge or Web Scraping audit history as application data.
- Maintaining institution-specific Knowledge collections or per-institution visibility.
- Selecting Knowledge per Agent or per institution.
- Running tenant and global Knowledge models at the same time.
- Automatically deduplicating future global sources.
- Changing the ownership model for Skills or MCP resources.
- Adding a separate platform Agent; the existing singleton Agent remains authoritative.

## Product Semantics

There is exactly one Knowledge Space, identified by the stable key `global`. It owns every source and every lifecycle object. An institution may be recorded as the portal context from which an action originated, but it never owns or limits the resulting resource.

A user may manage global Knowledge when either condition is true:

- the user is an active Platform Admin; or
- the user is an active institution admin entering through a workspace for which the user's membership and institution are both active.

An active institution admin can see and mutate sources created by any other administrator. This cross-institution behavior is deliberate. Non-admin members, disabled users, inactive memberships, and admins entering an inactive institution are denied.

Every published global source is indexed into the singleton Agent's serving workspace and is eligible for all Agent retrieval. There is no per-institution or per-Skill Knowledge selection.

## Data Model

### Singleton Knowledge Space

Add a `knowledge_spaces` root table with one allowed row:

```text
knowledge_spaces
  id          text primary key, constrained to "global"
  created_at  timestamptz
```

The schema seeds the `global` row. Application code exposes the key as a constant and never accepts an arbitrary Knowledge Space from the browser.

### Global ownership

Every production table whose rows own or reference a Knowledge or Web Scraping resource replaces tenant ownership with a required `knowledge_space_id` referencing `knowledge_spaces(id)`. No production Knowledge or Web Scraping table is exempt. The affected families are:

- Knowledge sources, revisions, chunks, jobs, parse drafts, upload batches, ingestion batches, indexed-document records, publication jobs, and LightRAG document mappings;
- Web Scraping jobs, attempts/runs, results/item revisions, bulk operations and their items, idempotency records, map selections, result artifacts, configurations, and schedules present in the cutover schema.

Composite foreign keys based on `(id, institution_id)` are replaced by global object relationships. UUID object IDs remain globally unique, while `knowledge_space_id = 'global'` provides an explicit aggregate boundary for queries, queues, and operational checks.

The domain tables do not retain `institution_id` as an ownership or compatibility column. Optional action provenance belongs in immutable audit metadata, not in lifecycle foreign keys.

### Audit

Global Knowledge mutations append immutable `audit_events` with `institution_id = null` and sanitized metadata containing:

- `owner_scope: "platform"`;
- `portal: "platform" | "workspace"`;
- `context_institution_id` and `context_institution_slug` only when the actor entered through a workspace;
- safe lifecycle metadata such as action, status, and stable object identifiers.

The context institution is provenance only. Audit readers and authorization logic must not reinterpret it as resource ownership. Secrets, signed URLs, raw external errors, and untrusted document content remain excluded from audit metadata.

### Storage

New objects use global prefixes:

```text
knowledge-files/global/{sourceId}/...
web-scrape-files/global/{jobId}/...
```

The exact suffixes continue to follow immutable revision/artifact conventions. No code reads legacy institution-prefixed paths after cutover. Browser access continues through short-lived signed URLs issued only after global Knowledge authorization; buckets remain private.

## Authorization Boundary

Introduce one server-side global Knowledge authorization abstraction with two trusted entry paths:

- a platform route calls `requirePlatformAdmin()` and produces a platform portal context;
- a workspace route calls `requireInstitutionAdmin(institutionSlug)` and produces a workspace portal context.

Both contexts resolve to the constant global Knowledge Space. Browser input may identify a source, revision, job, or UI operation, but it cannot choose a Knowledge Space or supply authorization claims.

Database mutation RPCs use a dedicated global-Knowledge authorization helper. It accepts the actor identity plus the server-derived portal context and verifies the corresponding live role. It does not require membership in an arbitrary target institution. Service-role execution remains the internal transport, not a substitute for actor authorization.

Direct authenticated access to internal job, mapping, lease, and artifact metadata remains denied. Every detail or mutation lookup constrains both the stable object ID and the global Knowledge Space so an unrelated UUID cannot cross into another resource domain.

## Routes and User Experience

### Navigation

The Platform sidebar becomes:

1. Instansi — `/platform`
2. Skills — `/platform/skills`
3. Knowledge — `/platform/knowledge`
4. Integrasi MCP — `/platform/mcp`
5. Kesehatan — `/platform/health`

Workspace navigation keeps its existing Knowledge entry.

### Route families

Platform routes mirror the complete workspace Knowledge surface:

```text
/platform/knowledge
/platform/knowledge/{sourceId}
/platform/knowledge/{sourceId}/review
/platform/knowledge/{sourceId}/original
/platform/knowledge/batches/{batchId}
/platform/knowledge/web-scraping
/platform/knowledge/web-scraping/new
/platform/knowledge/web-scraping/results
/platform/knowledge/web-scraping/jobs/{jobId}
/platform/knowledge/web-scraping/runs
/platform/knowledge/web-scraping/runs/{runId}
```

The corresponding `/workspace/{institutionSlug}/knowledge/...` routes remain. Both route families render and mutate the same rows.

### Shared presentation

Knowledge components receive an explicit route context containing `basePath`, portal kind, and optional institution display context. Presentational components never infer authorization or ownership from `usePathname`.

Links stay within the portal where the user began. A source opened from `/platform/knowledge` keeps platform URLs; the same source opened from a workspace keeps workspace URLs. Breadcrumbs and the Knowledge tab bar support both base paths.

The collection and detail headers display **Knowledge Global** and explain that published changes affect every Agent and institution. All existing capabilities remain available in both portals:

- file and text intake;
- batch progress;
- parse review and Markdown editing;
- detail, preview, replacement, retry, and deletion;
- publish and unpublish;
- Web Scraping creation, progress, review, retry, and result links.

Both portals share the same empty, filtered-empty, processing, failure, and recovery states.

## Service and Data Flow

### Intake and review

1. The route verifies the actor and builds a trusted portal context.
2. The service binds the operation to `knowledge_space_id = 'global'`.
3. File validation, signature inspection, MIME normalization, size limits, and text sanitization run before persistence.
4. Storage keys use the global prefix.
5. Source, revision, parse draft, and job rows are created atomically where the current lifecycle requires it.
6. Workers claim global jobs without institution filters.
7. Parse output remains isolated until an authorized administrator reviews and approves it.

Optimistic version checks remain mandatory for draft editing and other concurrent mutations.

### Indexing and publication

Key derivation APIs replace `institutionId` inputs with the stable global Knowledge Space key wherever the institution was only a namespace. Serving remains attached to the singleton global Agent workspace. Document keys include the global space key plus stable source, revision, pipeline, and ingestion identities as appropriate.

Publication remains asynchronous and idempotent. An item is globally available only after its serving mapping reaches the existing stable serving state. Unpublish removes it from the shared serving workspace before the source is reported as unpublished.

### Retrieval and citations

Agent retrieval queries the singleton global Agent workspace. Citation projection validates the referenced document against a currently serving global source and revision; it no longer accepts or filters by an institution ID.

The Skill Creator Knowledge adapter also uses the global collection in both platform and workspace editors. The existing `no_platform_knowledge_model` result is removed. An empty global collection returns the ordinary empty result.

### Web Scraping

Web Scraping is part of global Knowledge, not a separate tenant exception. Jobs, intermediate candidates, approvals, promoted Knowledge sources, every configuration or schedule table present at cutover, idempotency, and cleanup all use the global space. Actions taken from a workspace record portal provenance in audit but create global results.

### Cache invalidation

Knowledge cache invalidation is resource-based rather than tied to one route. A mutation invalidates the global collection/detail data and both portal path families. A change made through one portal must be visible through the other on the next render.

## Clean-Cut Procedure

The release is a maintenance-window cutover and is deliberately irreversible.

1. Put Knowledge and Web Scraping management into maintenance mode and stop the Knowledge and Scraping workers. Reject new Knowledge mutations before destructive work begins.
2. Run preflight checks for database connectivity, Storage access, LightRAG access, worker inactivity, and the exact set of Knowledge-owned tables, buckets, workspaces, documents, and parse jobs to purge. The preflight records counts only; it does not export content.
3. Delete every known old Knowledge document from the singleton serving workspace, every known candidate/index document from Knowledge-owned workspaces, and every outstanding parse job. `NOT_FOUND` is idempotent success. Any other unconfirmed remote deletion blocks cutover.
4. Delete all objects from Knowledge-owned prefixes/buckets, including `knowledge-files` and `web-scrape-files` content. Verify the owned object count is zero. No application backup is created.
5. Purge all old Knowledge and Web Scraping rows in dependency-safe order, including old audit events whose object domain is Knowledge or Web Scraping. The controlled cutover migration replaces and reinstalls the audit immutability guard around this one-time purge; normal application roles never receive audit deletion permission.
6. Apply the global schema, seed the singleton `global` space, install global RPCs/policies/indexes, and remove tenant Knowledge functions, constraints, columns, policies, and grants.
7. Regenerate database types and deploy the application and workers that understand only the global model.
8. Run clean-state verification: the global collection is empty, queues are empty, old Storage objects are absent, old remote documents are absent, and no current SQL/function/code path references institution-scoped Knowledge.
9. Re-enable management and start workers. Execute a synthetic global upload-to-publish-to-retrieval smoke test, then delete the synthetic source through the supported lifecycle.

The purge tooling and schema transition are rerunnable from explicit checkpoints. There is no fallback to legacy reads and no mixed-mode startup. If a step fails, services remain stopped until the failed step succeeds and clean-state verification passes.

## Error Handling and Recovery

- Authorization failures reveal no resource existence and perform no mutation.
- Upload and Storage failures remove newly staged objects when safe and return sanitized operator-facing errors.
- Worker jobs retain bounded retries, leases, stable failure codes, and explicit retry controls.
- Remote mutation ambiguity remains fail-closed; the UI does not claim publish, unpublish, or deletion success until the lifecycle confirms it.
- Parse and indexing checksums remain authoritative across Storage, database snapshots, and LightRAG.
- Optimistic conflicts preserve the newer revision and ask the administrator to reload or reconcile.
- Audit append failures follow the existing fail-closed rule for mutations that require an immutable audit receipt.
- During cutover, any unverified remote or Storage purge blocks activation of the global model.

## Testing and Acceptance

### Schema and database tests

- The singleton Knowledge Space permits only the `global` row.
- Current Knowledge and Web Scraping tables use the global foreign key and contain no tenant ownership columns or composite tenant foreign keys.
- Global mutation RPCs accept active Platform Admins and active institution admins, and reject every other actor state.
- Internal queues and mappings remain inaccessible to untrusted clients.
- Storage policies and signed-download services only expose objects after global Knowledge authorization.
- Publication, retry, review, cleanup, and Web Scraping transitions preserve their existing state-machine invariants under global scope.

### Service and component tests

- Platform and workspace loaders return the same source IDs, counts, statuses, batches, and scrape jobs.
- Mutating through either portal changes the single shared resource.
- Generated links and redirects remain within the initiating portal.
- Headers and navigation clearly identify the collection as global.
- Platform Skill Creator and workspace Skill Creator both retrieve from global Knowledge and return the normal empty state when it has no published sources.
- Cache invalidation makes cross-portal changes visible.

### Security tests

- Disabled users, non-admin members, inactive memberships, and inactive institutions cannot manage global Knowledge.
- Browser-supplied institution or Knowledge Space identifiers cannot change authorization or query scope.
- Original files, signed URLs, external errors, credentials, and document content do not leak through audit, logs, or failure summaries.
- Citation projection rejects unknown, non-serving, or stale mappings.

### End-to-end acceptance

1. Verify the post-cutover collection, queues, Storage, and Knowledge-owned LightRAG documents are empty.
2. Create and publish a source from `/platform/knowledge`; verify it appears in a workspace and is cited by the Agent.
3. Edit and unpublish that source from a workspace; verify the platform view changes and Agent retrieval no longer cites it.
4. Create, review, and promote a Web Scraping result from a workspace; verify the resulting source is visible and manageable from the platform route.
5. Exercise upload parsing, Markdown review, concurrent edit conflict, retryable failure, permanent failure, and deletion from both portal families.
6. Run repository checks proving that production Knowledge and Web Scraping code contains no institution-scoped query, RPC, key derivation, Storage prefix, or compatibility fallback.

## Documentation and Operations

Update the Knowledge, Web Scraping, LightRAG, local-development, deployment, and acceptance documentation to describe one global collection and the destructive cutover. The operator runbook must state clearly that old data is intentionally destroyed, maintenance mode is mandatory, and activation is blocked until remote, Storage, database, and code-scan verification all pass.
