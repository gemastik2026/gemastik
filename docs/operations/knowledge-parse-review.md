# Knowledge Parse Review

## State Machine

```
uploaded → parsing → awaiting_review → approved → indexing → ready
                           ↓
                       rejected (editable, save returns to awaiting_review)
                           ↓
                       parse_failed (retry_knowledge_parse resets)
                           ↓
                       index_failed (retry_knowledge_index reuses approved)
```

## Admin Actions

| Action | Source Status | Effect |
|--------|--------------|--------|
| Save draft | awaiting_review/rejected | Saves edited markdown, increments version |
| Reset draft | awaiting_review/rejected | Points back to parser markdown, increments version |
| Reject draft | awaiting_review | Sets rejected status |
| Approve draft | awaiting_review | Freezes markdown, creates index job |
| Reparse | any (except approved) | New revision/draft/parse job |
| Retry parse | parse_failed | New parse job on same draft |
| Retry index | index_failed | New index job on same approved draft |

## Storage Layout

```
{institutionId}/{sourceId}/
  original/{uuid}-{filename}           # Original upload
  edited-v{version}-{checksum}.md      # Editor saves
  parsed-{checksum}.md                 # Parser output
  final-{checksum}.md                  # Approved frozen markdown
  derivative.pdf                        # Office-to-PDF conversion
```

## Supported Formats

| Format | Extensions | Magic Bytes | MIME Type |
|--------|-----------|-------------|-----------|
| PDF | .pdf | `%PDF` | application/pdf |
| TXT | .txt | — | text/plain |
| Markdown | .md, .markdown | — | text/markdown |
| HTML | .html, .htm | `<!DOCTYPE` or `<html` | text/html |
| PNG | .png | `\x89PNG` | image/png |
| JPEG | .jpg, .jpeg | `\xFF\xD8\xFF` | image/jpeg |
| WebP | .webp | RIFF + WEBP | image/webp |
| DOCX | .docx | PK\x03\x04 (ZIP) | application/vnd.openxmlformats-officedocument.wordprocessingml.document |
| XLSX | .xlsx | PK\x03\x04 (ZIP) | application/vnd.openxmlformats-officedocument.spreadsheetml.sheet |
| PPTX | .pptx | PK\x03\x04 (ZIP) | application/vnd.openxmlformats-officedocument.presentationml.presentation |

## Batch Limits

| Limit | Value |
|-------|-------|
| Max files per batch | 20 |
| Max bytes per file | 20 MiB (20,971,520) |
| Max bytes per batch | 100 MiB (104,857,600) |
| Max parse attempts per job | 3 |
| Parse artifact TTL | 86400s (configurable via `AI_PLANE_PARSE_ARTIFACT_TTL_SECONDS`) |

## Database Objects

### Tables

- `knowledge_upload_batches` — batch grouping for multi-file uploads
- `knowledge_parse_drafts` — per-source draft with review status, versioning, checksums

### Enums

- `knowledge_review_status`: `parsing`, `awaiting_review`, `rejected`, `approved`, `parse_failed`
- `knowledge_batch_status`: `uploading`, `parsing`, `review`, `indexing`, `completed`, `partial_failure`, `failed`

### Extended Enums

- `knowledge_job_operation` now includes `parse_document`
- `processing_status` now includes `uploaded`, `parsing`, `awaiting_review`, `rejected`, `approved`, `indexing`, `parse_failed`, `index_failed`
- `job_status` now includes `ready`

### Key Functions

| Function | Role | Description |
|----------|------|-------------|
| `create_knowledge_upload_batch` | service_role | Creates a new upload batch |
| `create_knowledge_file_draft` | service_role | Creates source + revision + draft + parse job atomically |
| `complete_knowledge_parse` | service_role | Transitions draft to awaiting_review after successful parse |
| `save_knowledge_draft` | authenticated | Saves edited markdown with optimistic concurrency |
| `reset_knowledge_draft` | authenticated | Resets to parser output, increments version |
| `reject_knowledge_draft` | authenticated | Sets rejected status with error reason |
| `approve_knowledge_draft` | authenticated | Freezes markdown, creates index job (idempotent) |
| `reparse_knowledge_source` | authenticated | Creates new revision + draft + parse job |
| `retry_knowledge_parse` | authenticated | Retries parse on same draft after parse_failed |
| `retry_knowledge_index` | authenticated | Retries index on same approved draft after index_failed |
| `refresh_knowledge_batch_status` | service_role | Recalculates aggregate batch status |
| `update_knowledge_job_progress` | service_role | Updates job progress with lease validation |

## Queue

Jobs are stored in `knowledge_jobs` with `operation = 'parse_document'` or `'index_revision'`.
Workers claim jobs via lease mechanism (30s renewal, 90s TTL).

### Parse Job Lifecycle

```
create_knowledge_file_draft → pending → claimed → progress (0-100) → complete_knowledge_parse
```

### Index Job Lifecycle

```
approve_knowledge_draft → pending → claimed → progress (0-100) → source status = ready
```

## Rollback

1. Stop worker claims: pause knowledge-worker
2. Active approved mappings remain serving
3. No data loss — originals and drafts retained
4. To revert: use `request_lightrag_source_deactivation` on mis-approved sources
