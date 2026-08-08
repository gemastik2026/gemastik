# Enriched Knowledge Image Parsing and Preview

## Goal

Make image knowledge items use the full `knowledge` parsing pipeline, retain
the original image, store the enriched Markdown produced by parsing and visual
analysis, and show that enriched result on the Knowledge Item detail page.

## Current root cause

The PPID image was manually completed with the `chat-fast` parser profile. That
profile is intentionally OCR-only and produced a 635-byte Markdown artifact
with `visualDescriptionCount=0`. The Knowledge Item detail query also reads
`knowledge_sources.content_text`; image items do not populate that column, so
the detail page has no preview even though an indexed Markdown artifact exists.

## Design

### Parsing and enrichment

- Keep the uploaded PNG as the immutable original source.
- Explicitly send knowledge file parse jobs with `parseProfile: "knowledge"`.
- Use the existing MinerU hybrid/VLM configuration with image analysis enabled.
- Treat the enriched Markdown returned by the parser as the canonical review,
  indexing, and preview content. It must include OCR text plus visual
  descriptions for figures, diagrams, layout, and relationships.
- Keep the existing parser manifest statistics and use
  `visualDescriptionCount` as an observable quality signal.

### Storage and retrieval

- Do not add a second description column. The enriched Markdown is the single
  source of truth and is already stored as the final draft and indexed artifact.
- `getKnowledgeItemDetail` will load a bounded text artifact from
  `knowledge_indexed_documents.artifact_storage_key` for the active indexed
  revision, with `knowledge_sources.content_text` as a compatibility fallback.
- Storage download errors must not make the metadata page fail; the page shows
  a clear unavailable-preview state.
- Original files remain accessible through the existing `/original` route.

### Detail page

- Show a `Hasil parser & deskripsi visual` card when enriched text exists.
- Render Markdown for readability while preserving the exact parser output in
  an expandable raw-text view.
- Show a `Lihat file asli` link for file sources so administrators can compare
  the source image with its enriched result.
- Keep publication controls and revision metadata unchanged.

### Existing item migration

- Reparse the current PPID image into a new revision using the knowledge
  profile.
- Approve, index, and publish the new revision only after verifying that the
  enriched artifact contains visual descriptions. The previous published
  revision remains the fallback until the new revision is ready.

### Failure handling

- A parser failure leaves the existing published revision untouched and is
  reported through the existing parse/review state.
- A missing artifact produces an empty-state message, not a server error.
- Preview text is bounded server-side to protect the admin page from oversized
  artifacts.

## Testing and verification

- Unit-test the parse-job payload to prove the knowledge profile is explicit.
- Unit-test detail retrieval to prove indexed artifact text is preferred over
  empty `content_text` for file items.
- Unit-test the detail component for the enriched preview and original-file
  link.
- Run focused web and AI-plane parser tests, typecheck, and `git diff --check`.
- Verify the current PPID item through the authenticated UI: one published
  File item, enriched preview visible, original PNG reachable, and no stale web
  scrape item or job.
