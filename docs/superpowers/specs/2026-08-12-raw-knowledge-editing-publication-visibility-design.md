# Raw Knowledge Editing and Publication Visibility Design

**Date:** 2026-08-12
**Status:** Approved design, awaiting written-spec review

## Summary

Knowledge detail pages will again expose the canonical raw Markdown editor for
every indexed source type: `text`, `file`, `url`, and `web`. The editor will be
integrated with the current publication metadata and Publish/Unpublish controls
rather than restoring the older editing-only screen. Original files and URLs
remain immutable and read-only.

Knowledge collections will show processing and publication as two independent
states. A row can therefore communicate, for example, `Siap` and `Unpublished`
at the same time. Both values will also appear in the responsive card view.

Saving remains explicit and creates an immutable revision that is indexed in
the background. If the item was published when the edit was saved, the serving
revision stays available until indexing succeeds and then changes atomically to
the new revision. An unpublished item remains unpublished after editing.

## Context

The repository already contains most of the immutable editing lifecycle:

- verified Markdown snapshot loading;
- an optimistic-concurrency save service;
- a reducer-backed Markdown editor and safe preview;
- revision, job, and latest-wins worker safeguards; and
- metadata, processing-status, conflict, and danger-zone components.

Those capabilities stopped being reachable when the Knowledge detail routes
were changed to render the newer publication-only `KnowledgeItemDetail`. The
current collection also maps only `knowledge_sources.status`, so an indexed
item whose `active_revision_id` is null appears as `Siap` without revealing
that it is unpublished.

This change reunifies editing and publication without introducing a second
editing implementation.

## Goals

1. Let an authorized administrator edit canonical raw Markdown for all indexed
   Knowledge source types.
2. Keep raw editing, preview, metadata, processing state, and publication
   controls on one detail page.
3. Show processing state and publication state separately in collection tables
   and responsive cards.
4. Preserve immutable source and revision artifacts, optimistic concurrency,
   latest-wins indexing, and safe Markdown rendering.
5. Automatically cut a published item over to its newest successful edit
   without creating a serving gap.
6. Keep unpublished items unpublished when their content is edited.
7. Support both Platform and Workspace route families through shared domain
   services and presentation components.

## Non-goals

- Editing or replacing an original file, source URL, scraping configuration, or
  acquisition metadata.
- Editing pre-index intake/parser drafts from the ordinary detail route; those
  continue through the existing review workflow.
- Rich-text editing, raw HTML execution, autosave, or a revision-history UI.
- Inline or modal editing directly from the collection.
- Changing which actors may administer a Knowledge owner or changing the
  existing owner-scoped authorization model.
- Re-fetching, scraping, parsing, or extracting an original source merely to
  make legacy content editable.

## User Experience

### Collection

`KnowledgeItemCollection` will render two independent columns:

- **Status**: the existing processing state such as `Siap`, `Mengindeks`, or
  `Gagal indeks`.
- **Publikasi**: a badge containing exactly `Published` or `Unpublished`.

Responsive cards will expose the same two labeled values. Publication state is
derived from the stable serving pointer: a non-null `active_revision_id` is
`Published`; null is `Unpublished`. An in-flight Publish or Unpublish action is
shown separately as progress and must not cause the stable badge to claim a
transition before the worker completes it.

Filters and processing-status counts remain processing-oriented in this scope.
Adding a separate publication filter is not required because the immediate
problem is status visibility, not collection filtering.

### Unified detail page

The Platform and Workspace detail routes render one shared detail surface with:

- source title and processing/publication badges;
- raw Markdown and preview tabs;
- immutable metadata and original-file link where applicable;
- processing and revision status;
- Publish/Unpublish controls and their progress/failure states; and
- the existing separated delete danger zone.

The editor is available for `text`, `file`, `url`, and `web` items whenever a
verified canonical Markdown artifact exists. The UI calls the editable content
`Raw Markdown` so users do not confuse it with an original binary file or the
HTML behind a URL.

The existing Knowledge title input remains editable alongside the raw Markdown.
No other acquisition or provenance field becomes editable.

Saving is explicit through `Simpan & indeks ulang`; there is no autosave. The
existing `Batalkan perubahan`, preview, validation, save-state, unsaved-change
guard, conflict recovery, and retry behavior remain available.

If no verified canonical content exists, the detail page shows an explicit
`content_unavailable` explanation. It must not initialize an empty editor,
fetch the URL, rerun scraping, or parse the original file. The administrator
may use an existing parser-review route when one is legitimately available or
create a new Knowledge item from the source.

## Architecture

### Shared collection contract

The collection query must select `active_revision_id` in addition to the
existing safe source columns and map it into a `publicationState` field. The
shared collection view model therefore carries both:

```text
status: KnowledgeProcessingStatus
publicationState: "published" | "unpublished"
```

Workspace and Platform collections use this same mapping. Owner labels remain
conditional and independent of publication state.

### Shared detail contract

The two currently competing detail presentations will become one composed
surface. It will use the richer editable source loader as its base and augment
that result with publication data required by the current publication controls,
including:

- indexed revision identity;
- stable publication state;
- pending publication action and sanitized failure;
- verified preview/edit content; and
- provenance links for original files and scrape results.

The component boundary should keep responsibilities focused:

- the route authenticates and constructs a trusted Knowledge context;
- the loader resolves a single unified detail view;
- `KnowledgeEditor` owns draft and save interaction;
- publication controls own only Publish/Unpublish requests and polling;
- metadata and processing components remain read-only; and
- the parent detail surface coordinates refresh without duplicating domain
  state-machine logic in React.

Both route families bind the same service operations to their own trusted
authorization context and route base. Mutations invalidate both relevant
Platform and owner Workspace views through the existing resource revalidation
helpers.

### Canonical content loading

The editor loads content in this order:

1. the immutable snapshot attached to the latest revision, verified against
   its recorded checksum; or
2. only for a legacy revision without a usable snapshot, the verified indexed
   Markdown/text artifact belonging to that same revision.

The fallback must never show an older indexed artifact when a different newer
revision exists, because saving it would silently overwrite newer work. An
artifact with an unsupported media type, wrong revision, missing checksum, or
failed checksum validation produces `content_unavailable`.

No content used by the editor is obtained by downloading an original binary,
fetching a URL, invoking Firecrawl, or running a parser during a detail read.

### Save path

The existing immutable revision save path remains authoritative:

1. Validate the source ID, expected edit version, title, and Markdown.
2. Normalize line endings before byte measurement and hashing.
3. Create a new revision UUID and checksum-addressed private Storage snapshot
   with `upsert: false`.
4. In one database transaction, lock the source, verify the expected version,
   create the revision and indexing job, advance the latest-revision pointer,
   supersede older pending work, and record whether the newest revision should
   activate when ready.
5. Index only the immutable snapshot.
6. Clean up an unreferenced newly uploaded object when the transaction fails.

The current validation remains unchanged: normalized title length is 2–200
characters, normalized Markdown must be non-empty, and its UTF-8 size must not
exceed 20 MiB.

## Publication and Indexing Semantics

The three source pointers retain separate meanings:

- `latest_revision_id`: newest administrator-selected edit;
- `indexed_revision_id`: newest revision that completed indexing; and
- `active_revision_id`: revision currently serving Agent retrieval, or null
  when unpublished.

### Editing a published item

When a save transaction sees a stably published source, the new latest revision
records an `activate when ready` intent. The currently active revision remains
serving throughout indexing. After the new revision and all of its mappings are
ready, a guarded transaction may move both the indexed and active pointers to
that revision atomically.

The activation guard requires all of the following:

- the target is still `latest_revision_id`;
- its job and mappings completed successfully;
- it has not been superseded or deleted;
- its activate-when-ready intent is still valid; and
- no Unpublish transition is pending or has completed since the edit.

If any guard fails, the target cannot change the serving pointer. A superseded
job cleans up only its non-serving mappings.

### Editing an unpublished item

An unpublished save records no activation intent. Successful indexing advances
`indexed_revision_id`, but `active_revision_id` stays null. The collection and
detail page continue to show `Unpublished` until an explicit Publish action
succeeds.

### Publication changes during indexing

An Unpublish request transactionally cancels activation intent for every
in-flight edit of that source before asynchronous removal proceeds. Therefore,
an edit worker completing after the request cannot republish the item.

An explicit Publish request continues to use the supported publication worker.
For an unpublished item, Publish is disabled while its latest revision is still
indexing, so the action cannot accidentally publish an older indexed revision.
For a published item, Unpublish remains available during edit indexing and
cancels the pending automatic cutover. The UI must never claim that an unready
edit is serving.

Later saves supersede earlier saves. Only the latest eligible revision can
advance either indexed or active state.

## Concurrency and Client State

The existing optimistic edit version remains mandatory. A save made against an
old version returns `Konten berubah di sesi lain` without changing Storage
references or database state. The client retains its local draft and offers:

- `Muat versi terbaru`; or
- `Timpa dengan perubahan saya` using the confirmed current version.

Typing that occurs while a request is in flight must not be overwritten by the
response. Only the snapshot actually sent becomes the new server baseline, so
new keystrokes remain dirty. The editor stays enabled while indexing occurs.

Publication polling and indexing polling may share a parent coordinator, but
must update only their respective server states. Neither poll replaces an
unsaved title or Markdown draft.

## Error Handling and Security

- Authorization failures reveal no source existence and perform no mutation.
- Every read and mutation scopes the source through its actual Knowledge Space
  owner and trusted Platform/Workspace context.
- Snapshot and indexed-artifact checksum failures fail closed as
  `content_unavailable`.
- A failed edit indexing job leaves the old published revision serving, or
  leaves an unpublished item unpublished. Saving again creates a new retry
  revision.
- A failed Publish/Unpublish request preserves the stable publication badge and
  shows a sanitized retry message.
- Preview continues through the safe Markdown renderer. Raw HTML, scripts,
  event handlers, dangerous URLs, remote images, iframes, and forms are not
  executed.
- Raw Markdown, original content, signed URLs, Storage paths, credentials, and
  external error bodies must not enter logs or audit metadata.
- Delete invalidates pending indexing/activation eligibility before asynchronous
  cleanup and never permits a late worker to reactivate the source.

## Testing

### Unit and component tests

- Collection mapping derives publication state from `active_revision_id`.
- Desktop tables and responsive cards render processing and publication
  independently.
- The unified detail renders an editor for `text`, `file`, `url`, and `web`.
- Verified legacy artifacts are editable only when they match the target
  revision; mismatches render `content_unavailable`.
- Publication progress does not prematurely change the stable badge.
- Editor validation, dirty state, in-flight typing, retry, and conflict controls
  retain their existing behavior.

### Integration and database tests

- Saving creates an immutable snapshot/revision and never mutates original
  content.
- A published edit keeps the old active revision until successful atomic
  cutover.
- An unpublished edit advances the indexed pointer without setting the active
  pointer.
- Unpublish during indexing cancels pending automatic activation.
- A second save supersedes the first; an older job cannot activate.
- Indexing failure preserves the previous serving revision.
- Workspace and Platform contexts enforce the same owner-scoped permissions and
  return the same underlying source state.

### End-to-end acceptance

1. Verify `Published` and `Unpublished` appear alongside processing status in
   both desktop and responsive collection presentations.
2. Edit and preview each of the four source types through the detail surface.
3. Save a published item, verify the old revision remains available during
   indexing, then verify automatic cutover.
4. Save an unpublished item and verify it remains absent from Agent retrieval.
5. Request Unpublish while an edit indexes and verify the worker cannot
   republish it.
6. Exercise simultaneous edits, failed indexing with retry, unavailable legacy
   content, and deletion with an in-flight job.
7. Repeat representative flows from both Platform and Workspace routes and
   verify cross-portal cache refresh.

## Acceptance Criteria

- Every indexed Knowledge type exposes verified raw Markdown editing when its
  canonical content exists.
- Original acquisition inputs remain immutable.
- The list visibly distinguishes `Siap + Unpublished` from `Siap + Published`.
- Published edits cut over automatically only after successful indexing and
  never introduce an Agent retrieval gap.
- Unpublished edits remain unpublished.
- Unpublish wins against any in-flight automatic edit activation.
- Older or failed jobs cannot replace the latest successful eligible revision.
- Workspace and Platform routes share behavior without duplicating lifecycle
  logic.
- Focused tests, the full affected web test suite, typecheck, lint, production
  build, and browser verification pass before completion is reported.
