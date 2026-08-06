# Agent Skills API, Evaluation Removal, and Attachment Pipeline Simplification Design

**Date:** 2026-07-29
**Status:** Approved design, pending implementation plan
**Scope:** Three workstreams — (A) a machine-facing REST API that lets AI coding
agents manage skills and drive citizen conversations end-to-end for iterative
skill refinement; (B) removal of the entire in-platform skill-evaluation system;
(C) a simplified attachment pipeline: no storage encryption, MinerU parse-to-
markdown for documents, and native vision input for images.

## Objective

AI coding agents (OpenCode, Claude Code, Codex, etc.) become the primary tool for
refining and perfecting Gov-Agent skills. They iterate against the live platform
through APIs that exercise the exact production paths:

```
coding agent ──Bearer token──► /api/v1/skills/*        (full skill lifecycle)
             ──Bearer token──► /api/gov-agent/**       (citizen conversation,
                                                         attachments, approvals)
             loop: revise skill → publish → converse → observe → revise
```

Because the coding agent performs evaluation itself (by conversing with the live
agent), the in-platform evaluation system (external evaluator service, evaluation
sessions, benchmark UI, description optimizer) is deleted.

The attachment pipeline is simplified at the same time: files are stored
unencrypted, documents are parsed by MinerU into markdown that is handed directly
to the agent model (no LightRAG indexing for turn attachments), and images are
injected natively into the multimodal Gov-Agent model (`gemma4:e2b-it-bf16`).

## Decisions (from brainstorming)

| Area | Decision |
|---|---|
| API surface | **REST + Bearer token** inside the existing Next.js app. No new service. An MCP wrapper may be added later on top of the REST API without changes. |
| API scope | Read (list/detail/package/revisions), create skill, commit revisions, replace form fields, publish/unpublish, archive/restore, hard delete. Full lifecycle. |
| Evaluation | Performed by the coding agent via back-and-forth conversations over the API. The whole in-platform evaluation system is removed. |
| Evaluation fidelity | Bearer-authenticated calls use the **same citizen contracts** (NDJSON turn stream, prompt descriptors, approval inputs) so evaluation exercises the real gatekeeper and runtime. |
| Storage encryption | **Removed.** Attachment objects are stored plaintext in the private Supabase Storage bucket. Defense in depth: private bucket, RLS, short-lived signed URLs, expiry/deletion. |
| Document content | LightRAG indexing for turn attachments is removed. MinerU parses documents to markdown via the adapter's existing `parse-jobs` API; markdown is stored on the attachment row and handed to the agent model directly (no RAG). |
| Image content | Images (png/jpeg/webp) skip parsing entirely; they become `ready` at finalize and are injected as native `input_image` content to the multimodal model on the turn that references them. |
| MCP pass-through | Unchanged in behavior: document policies gate which attachments travel with a mutation; dispatch downloads plaintext bytes (no decrypt step). |
| Knowledge base | Admin knowledge stays on the full LightRAG pipeline. Untouched. |

## Current State

### Skills

- Skills are `SKILL.md` packages stored as immutable revisions in Supabase
  Storage; metadata across `skills`, `skill_packages`,
  `skill_package_revisions`, `skill_package_files`, upload/cleanup tables, and
  `skill_fields` (`supabase/migrations/20260723170000_agent_skill_packages.sql`
  onward).
- Authoring happens in the Skill Studio UI backed by `lib/skills/service.ts`
  (`SkillRevisionService`, `SkillLifecycleService`) and
  `lib/skills/repository.ts` (`createSupabaseSkillRepository`).
- **Live semantics (verified):** `commit_skill_revision` immediately updates
  `skills.name/description/instructions` and `package_revision_id`; the live
  agent (`lib/gov-agent/live-agent.ts`) reads those columns where
  `publication_status = 'published'`. Saving a revision on a published skill is
  **immediately live**; publish/unpublish is a visibility gate, not revision
  pinning.
- Only two seeded skills exist (`scripts/bootstrap-ppid-mvp.ts`): Pelacakan
  Status, Permohonan Informasi.
- No machine-facing API exists; all writes go through browser server actions
  with Supabase session auth.

### Citizen conversation API

- `POST /api/gov-agent/conversations` creates a conversation bound to an
  anonymous browser cookie (`bindingHash`); `POST
  /api/gov-agent/conversations/{id}/turns` runs a turn and streams NDJSON
  (`lib/gov-agent/contracts.ts`): `session`, `state`, `token`, `citation`,
  `prompt` (consent/review/confirmation/handoff), `tool_status`, `error`.
- Turn inputs (`message`, `consent`, `review`, `confirmation`) can already
  drive the entire citizen flow including mutation approvals.
- Attachments: intent (`POST .../attachments`) → signed upload URL →
  `.../finalize` → async job → `ready`; reviews via
  `.../attachment-reviews`; max 50 MiB/file, 10 attachments/turn.

### In-platform evaluation (to be removed)

- `lib/skill-evaluations/` (client, control, contracts, promotion,
  callback-token, mcp-bridge, audit) talks to an external evaluator service
  (AI plane, port 9631).
- Routes: `app/api/internal/skill-evaluations/*`,
  `app/api/workspaces/[institutionSlug]/skill-evaluations/*`.
- UI: `components/skill-studio/evaluation/*` (EvaluationWorkspace,
  BenchmarkReview, DescriptionOptimizer).
- Table: `skill_evaluation_sessions`; ~13 test files plus E2E mock evaluator
  server.

### Attachment pipeline (to be simplified)

- `finalize` encrypts bytes (AES-GCM, `lib/gov-agent/attachments/crypto.ts`)
  into the final bucket, then enqueues a job misleadingly named `virus_scan`.
- The worker (`worker/attachment-worker.ts`) decrypts and calls
  `processAttachment` (`lib/gov-agent/attachments/ai-plane.ts`), which uploads
  to the LightRAG adapter; the adapter runs MinerU parsing **and** full
  LightRAG indexing/embedding; state becomes `ready`.
- `read_turn_attachments` and `suggest_attachment_fields`
  (`lib/gov-agent/attachments/retrieval.ts`, `extraction.ts`) run RAG queries
  against the per-conversation LightRAG session workspace.
- The LightRAG adapter already exposes standalone parse jobs
  (`contracts/lightrag-adapter-v1.openapi.yaml`):
  `POST /v1/workspaces/{key}/parse-jobs` → poll `GET .../parse-jobs/{key}` →
  `GET .../artifacts/markdown` (`text/markdown`). The platform's
  `lib/lightrag/client.ts` does **not** yet implement these methods.
- Gov-Agent model is `gemma4:e2b-it-bf16` (multimodal) via Ollama; the Agents
  SDK v0.14 accepts multimodal input items (`input_text` + `input_image`).

## Workstream A — Skills API + Bearer Auth

### A.1 Authentication

- New env on `platform-web`: `PLATFORM_AGENT_API_TOKEN`, optional
  `PLATFORM_AGENT_API_TOKEN_NEXT` (active/next rotation, same pattern as
  `PPID_MCP_ACCESS_TOKEN`). Server-only; never exposed to the browser.
- New helper `lib/api/auth.ts`: extracts `Authorization: Bearer <token>`,
  timing-safe comparison against active then next token. Returns an identity
  `{ bindingHash }` where `bindingHash = HMAC-SHA256(token, "agent-api")` so
  token-authenticated conversations have a stable, resumable owner.
- On `/api/gov-agent/**` routes, a valid bearer token is an **alternative** to
  the binding cookie: it skips the cookie requirement and the origin check.
  Browser cookie flow is unchanged (no regression for citizens).
- Token scope = full access to everything the API offers. No per-institution
  scoping (single global agent; YAGNI).
- Missing/invalid token → `401 {"error":"UNAUTHORIZED"}`. No rate-limit
  changes in this spec.

### A.2 Endpoints (`/api/v1/skills`)

All JSON. All mutations require `expectedLockVersion` (optimistic concurrency,
same as the studio). Response envelope mirrors existing API style.

| Method & path | Purpose | Reuses |
|---|---|---|
| `GET /api/v1/skills` | List skills; filters `owner_scope`, `publication_status`. Returns id, name, description, status, `lockVersion`, active revision id. | `lib/skills/queries.ts` |
| `GET /api/v1/skills/{id}` | Skill detail + form fields + active revision metadata. | `SkillRevisionService.load()` |
| `GET /api/v1/skills/{id}/package` | Whole package in one call: file manifest + all text file contents inline. | studio `loadStudio` path |
| `POST /api/v1/skills` | Create skill (always `unpublished`) from `{name, description, instructions, fields?, files?}`. When `files` is omitted, the server synthesizes a single-file package (`SKILL.md`) from name/description/instructions. | `SkillLifecycleService.create()` |
| `POST /api/v1/skills/{id}/revisions` | Commit new revision: `{files: [{path, content}], expectedLockVersion, source: "api"}`. Name/description/instructions are re-projected from `SKILL.md`. | `commitWithUpload` + `lib/skills/validator.ts` |
| `PUT /api/v1/skills/{id}/fields` | Replace form fields: `[{fieldKey, label, fieldType, isRequired, sortOrder, validation}]`. **New write path** (fields today are seeded only). | repository + service-role client |
| `POST /api/v1/skills/{id}/publish` | Publish → visible to the live agent. | `SkillLifecycleService.publish()` |
| `POST /api/v1/skills/{id}/unpublish` | Unpublish → hidden. | `SkillLifecycleService.unpublish()` |
| `POST /api/v1/skills/{id}/archive` | Archive (restorable). | `SkillLifecycleService.archive()` |
| `POST /api/v1/skills/{id}/restore` | Restore from archive. | `SkillLifecycleService.restore()` |
| `DELETE /api/v1/skills/{id}` | Hard delete; body `{expectedLockVersion}`. Enqueues storage cleanup jobs processed by `cleanup-skill-packages.ts`. Irreversible. | `SkillLifecycleService.hardDelete()` |

### A.3 Write data flow (commit revision)

```
POST /api/v1/skills/{id}/revisions {files, expectedLockVersion}
  → bearer auth (401)
  → zod body schema (400 INVALID_REQUEST)
  → validator.ts: SKILL.md entrypoint exactly once, path safety, size limits,
    ≤128 files (422 VALIDATION_FAILED + warnings)
  → upload files to skill-packages bucket
  → RPC commit_skill_revision(expectedLockVersion)
      ├─ lock matches → new revision + projected name/description/instructions
      │                 ⚠ if skill is published → IMMEDIATELY LIVE
      └─ stale lock   → 409 EDIT_CONFLICT {currentLockVersion}
  → audit event skill.revision_committed (source: 'api')
  → 200 {skillId, revisionId, lockVersion, publicationStatus}
```

**Documented semantics (large warning in the API runbook):** committing a
revision on a published skill goes live immediately — identical to the Skill
Studio save semantics. Recommended refinement loop on a production skill:
`unpublish → edit → publish → test → repeat`, or edit freely on
staging/development.

### A.4 Conversation access for evaluation

No new endpoints. Bearer auth is accepted on the existing routes:

- `POST /api/gov-agent/conversations` — create (no cookie minted for bearer;
  `bindingHash` derived from the token).
- `GET /api/gov-agent/conversations/current`, `GET
  /api/gov-agent/conversations/{id}` — resume/inspect.
- `POST /api/gov-agent/conversations/{id}/turns` — NDJSON stream; drive
  `message`/`consent`/`review`/`confirmation` inputs including mutation
  approvals.
- `POST /api/gov-agent/conversations/{id}/attachments`,
  `POST .../attachments/{aid}/finalize`, `GET .../attachments/{aid}`,
  `POST .../attachments/{aid}/retry`, `POST .../attachment-reviews` —
  citizen-realistic upload simulation (bytes go directly to the signed upload
  URL, then finalize).

Documented evaluation loop (`docs/operations/agent-api.md` + reference script):

```
1. POST /api/v1/skills/{id}/revisions      (candidate instructions)
2. POST /api/v1/skills/{id}/publish        (must be published to be live)
3. POST /api/gov-agent/conversations       (one conversation per eval case)
4. POST .../turns                          (observe prompt/tool_status events;
                                            answer review/confirmation prompts)
5. (optional) attachment simulation as above
6. judge behavior → back to 1
7. finish: keep published, or unpublish/archive; DELETE to hard delete
```

## Workstream B — Removal of In-Platform Evaluation

| Delete | Location |
|---|---|
| Evaluator client & control | `lib/skill-evaluations/` (entire directory) |
| API routes | `app/api/internal/skill-evaluations/*`, `app/api/workspaces/[institutionSlug]/skill-evaluations/*` |
| Studio UI | `components/skill-studio/evaluation/*` plus their entry points/props in the studio |
| Table | migration dropping `skill_evaluation_sessions` |
| Service | `evaluator` (port 9631) from AI-plane compose + related env/docs |
| Tests | 7 unit + 2 component + 1 integration + E2E `agent-skill-evaluation.spec.ts` + `tests/e2e/helpers/skill-evaluator-server.ts` |
| Docs | evaluation sections of `docs/operations/agent-skill-studio.md`, AI-plane READMEs |

Kept: the historical `'evaluation'` value in the revision `source` enum (old
rows), the mock **generator** server (AI co-authoring is a separate feature and
stays), and `commitEvaluationCandidate`-adjacent commit plumbing in
`lib/skills/service.ts` only insofar as it is shared with normal commits —
anything evaluation-only is inlined/removed during implementation.

## Workstream C — Attachment Pipeline Simplification

### C.1 Three attachment paths

```
                        ┌─ IMAGE (png/jpeg/webp) ──────────────────────┐
                        │ finalize → plaintext store → ready AT ONCE    │
                        │ (no async job)                                │
                        │ turn with attachmentIds: bytes → base64 data  │
                        │ URL → input_image parts to gemma4:e2b-it-bf16 │
upload → staging ───────┤ (agent sees images natively)                  │
 (magic-byte inspect)   ├─ DOCUMENT (pdf/docx/xlsx/pptx) ──────────────┤
                        │ finalize → plaintext store → job              │
                        │ "parse_document" → adapter parse-jobs (MinerU)│
                        │ → markdown → attachments.parsed_markdown →    │
                        │ ready; read_turn_attachments returns markdown │
                        │ directly to the model (no RAG)                │
                        └─ BOTH: MCP pass-through unchanged ───────────┘
                           (document policies gate dispatch; plaintext
                           download, no decrypt)
```

Routing rule: `detectedMime` ∈ {image/png, image/jpeg, image/webp} → image
path; pdf/office → document path. Other image formats (gif/bmp/tiff) keep
their current handling (not part of the vision path).

### C.2 Changes

| Area | Change |
|---|---|
| `finalize` | Drop AES-GCM; store plaintext at `attachments/{conversationId}/{attachmentId}`; images → `ready` immediately; documents → enqueue job kind `parse_document` (renamed from `virus_scan`). |
| Migration | New nullable `attachments.parsed_markdown text`; drop `object_iv`, `object_authentication_tag`; rename job kind; mark pre-cutover encrypted attachments `expired` (no backfill). |
| Worker | Download plaintext → `createParseJob` (multipart, HMAC-signed — **new methods** on `LightRagClient`) → poll `getParseJob` → on success fetch `getParseArtifact(markdown)` → store markdown in `parsed_markdown` (truncate at 1 MB with a truncation marker appended) → `ready`; on failure → `failed` + safe code. |
| `read_turn_attachments` | Rewrite: load `parsed_markdown` for ready document attachments of the turn; return to the model with caps (40k chars/file, 100k total, truncation marker). Citations become `{sourceId: attachmentId, title: displayName}`. |
| `suggest_attachment_fields` | Rewrite: markdown + field descriptors are returned to the agent model, which extracts values itself. Images need no tool — the model reads them from vision input. |
| Turn runner | Build SDK input as input items (`input_text` + up to 4 `input_image` parts, ≤10 MiB each) for ready image attachments referenced by the turn's message; excess images produce a note to the agent. Scripted test model extended to capture multimodal input. |
| Pass-through dispatch | `loadAttachmentDocuments`: plaintext download (decrypt removed). |
| Deleted | `lib/gov-agent/attachments/crypto.ts`, `retrieval.ts` (RAG), `extraction.ts` (LightRAG), session workspace/document key derivation for attachments, env `ATTACHMENT_ENCRYPTION_KEY`. |
| Untouched | Admin knowledge base (full LightRAG pipeline), adapter contract, MinerU deployment in the AI plane. |

### C.3 Accepted trade-offs (decided by the project owner)

1. **Plaintext at rest.** Citizen attachments (PII) are no longer encrypted in
   storage. Remaining defenses: private bucket, RLS, short-lived signed URLs,
   binding/token-scoped access, expiry and conversation-lifecycle deletion.
2. **No backfill.** Pre-cutover encrypted attachments become unreadable and
   are marked `expired` by the migration.
3. `parsed_markdown` holds PII in the database — equivalent exposure to the
   status quo (LightRAG stores the same content).
4. Documents still require polling to `ready` (async parse, seconds to tens of
   seconds). Images are ready synchronously.

### C.4 Implementation-time verifications

- One integration test proves `gemma4:e2b-it-bf16` via Ollama accepts
  `input_image` content through the SDK's OpenAI-compatible provider.
- One integration test proves the adapter's `parse-jobs` → markdown artifact
  round-trip from `LightRagClient`.

## Error Contract

Consistent across all new endpoints: `{error: CODE, details?}` —
`401 UNAUTHORIZED`, `400 INVALID_REQUEST`, `404 NOT_FOUND`,
`409 EDIT_CONFLICT {currentLockVersion}`, `413 PAYLOAD_TOO_LARGE`,
`422 VALIDATION_FAILED {warnings}`, `500 INTERNAL_ERROR`. Gov-agent routes
keep their existing stream error codes.

## Testing

- **Unit:** bearer auth helper (valid/invalid/next-token rotation, timing-safe
  shape); every `/api/v1/skills/*` handler against a mocked service layer;
  bearer branches in gov-agent route guards; image-vs-document routing;
  vision input builder (caps, skip notes); markdown truncation.
- **Integration:** full skill lifecycle over HTTP against test Supabase
  (create → revision → fields → publish → unpublish → archive → restore →
  hard delete); `commit` on a published skill is immediately visible to
  `loadLiveGovAgent`; attachment image path reaches `ready` synchronously;
  document path round-trips MinerU markdown; pass-through dispatch forwards
  plaintext bytes.
- **E2E:** reference coding-agent script (Node) running the full loop:
  create draft → publish → converse to confirmation → upload image + document
  → revise instructions → observe changed behavior → unpublish → hard delete.
  The script ships in `scripts/` and is documented as the usage example.
- **Regression:** citizen cookie flow E2E stays green (bearer auth does not
  weaken cookie binding or origin checks); knowledge-base tests unaffected.
- **Deletion safety:** `npm run typecheck`, `npm run lint`, and the full test
  suite green after evaluation-system removal.

## Out of Scope

- Platform-owned MCP server wrapping the REST API (possible future addition).
- Per-institution or per-skill API tokens; token management UI.
- Rate limiting / audit viewer for the agent API beyond existing audit events.
- Direct MinerU bypass for knowledge-base ingestion.
- Image downscaling/preprocessing before vision injection.
- Archive/hard-delete of conversations via API (citizen retention unchanged).

## Documentation Updates

- New: `docs/operations/agent-api.md` (auth, endpoints, evaluation loop,
  attachment simulation, revision-live warning, reference script).
- Update: `docs/operations/agent-skill-studio.md` (evaluation removed),
  `README.md` (env table: `PLATFORM_AGENT_API_TOKEN[_NEXT]`, removed
  `ATTACHMENT_ENCRYPTION_KEY`, evaluator service), AI-plane docs (evaluator
  removal), `AGENTS.md` if present.
