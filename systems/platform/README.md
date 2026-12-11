# Platform

Platform Layanan Publik berbasis AI dengan Gov-Agent concierge, agent management
workspace, dan PPID MCP adapter untuk integrasi dengan sistem PPID.

## Skill editor

Admins create and edit Skill packages through the manual Skill Studio in both
the platform and institution portals. Import, validation, Save revision,
Publish, archive, restore, duplicate, and hard delete remain available. The AI
Skill Creator, its session workspace, tool loop, and sandbox have been removed.

## Components

| Component | Tech | Port |
|---|---|---|---|
| API | NestJS | 4000 |
| Web app | Next.js | 3000 |
| Knowledge worker | Node.js | Profile: `worker` |
| Scraping worker | Node.js | Profile: `worker` — connects to AI-plane Firecrawl via the local SSH tunnel |

## Architecture

```text
Platform web
  -> encrypted mcp_connections (URL + Bearer credential)
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server
  -> private /integration/v1/* (different Bearer)
  -> ppid-api
```

Platform does not operate institution MCP servers. The `platform-web` service
stores encrypted MCP connection credentials and calls the PPID-owned MCP
endpoint over HTTPS.

## Firecrawl scraping

For browser-based QA of Knowledge and Scrape Jobs, see the
[exploratory testing runbook](./knowledge-exploratory-testing.md).

## Knowledge generations

Every Knowledge Space has one active LightRAG generation and its own workspace.
Publish and Unpublish never mutate the serving workspace in place:

1. The knowledge worker claims publication jobs in per-space order.
2. It copies the active generation manifest, adds, replaces, or removes the
   requested revision, and builds a complete candidate workspace from the
   immutable reviewed artifacts.
3. Every candidate document must reach `processed` with the expected checksum;
   a direct verification query must return only references from the target
   manifest (or `no_evidence` for the last Unpublish).
4. The active pointer, source/revision serving state, and job completion are
   switched in one PostgreSQL transaction that also checks the worker lease and
   that the job base is still the active generation.
5. Old workspaces are cleaned asynchronously only after every read lease that
   selected them has ended.

Citizen retrieval takes read leases for all allowed generations in one short
transaction, renews them while streaming, and validates each returned
`documentKey` against that generation's manifest before emitting tokens or
citations. A stream that crosses a publish finishes against the generation it
started with; the next query sees the new generation immediately.

Reviewed file, batch, text, and URL artifacts are the publication input. Local
chunk embeddings are no longer created for new revisions; the artifact and
`indexed_revision_id` are written together by
`complete_knowledge_revision_index`.

Required AI-plane settings: `LIGHTRAG_ADAPTER_URL`,
`LIGHTRAG_SERVICE_TOKEN`, `LIGHTRAG_SIGNING_SECRET`, and optionally
`LIGHTRAG_WORKSPACE_SECRET` (defaults to the signing secret).

Platform does **not** host Firecrawl services. The five-service Firecrawl module
(`firecrawl-api`, `firecrawl-playwright`, `firecrawl-redis`, `firecrawl-rabbitmq`,
`firecrawl-postgres`) runs on the AI server and is owned by the AI-plane operator.

Platform runs only `platform-scraping-worker` (worker profile), which connects to
the AI-plane Firecrawl API through the local OpenSSH tunnel:

- Container URL: `http://host.docker.internal:13002`
- Host-process URL: `http://127.0.0.1:13002`
- no public or credential fallback
- Firecrawl target fetches retain direct outbound mode
- Loopback-only port 3002 exposed on the AI server

Scrape Jobs are the only user-facing execution aggregate. There are no reusable
scrape configurations, schedules, recurring jobs, or Batch Scrape operations.
Full request options live only in `web_scrape_jobs.request_options` and are
permanently purged after accepted results are indexed (or immediately after Map
discovery persistence); failed/cancelled jobs retain them for one-click Retry.
Reviewed and indexed content becomes a Knowledge Item that exposes only
Publish/Unpublish. Browser traffic stays on authenticated same-origin Next.js
routes; Firecrawl, SSH tunnel, Storage, and LightRAG settings are
server-owned.
See [Firecrawl Admin Scraping](../../docs/operations/firecrawl-admin-scraping.md)
for operations and cutover runbook sections.

### Local SSH tunnel

One OpenSSH session exposes LightRAG, Firecrawl, and Ollama from the AI server.
Run it in its own terminal before Compose and keep it running:

```bash
cd /path/to/gemastik
npm run ai:tunnel
```

The command uses the existing `ai-server` SSH alias and forwards loopback
ports only:

| Host tunnel       | AI-server loopback | Service   |
| ----------------- | ------------------ | --------- |
| `127.0.0.1:19621` | `127.0.0.1:9621`   | LightRAG  |
| `127.0.0.1:13002` | `127.0.0.1:3002`   | Firecrawl |
| `127.0.0.1:21434` | `127.0.0.1:11434`  | Ollama    |

Containers use `host.docker.internal` with those local ports; processes running
directly on the host use `127.0.0.1` with the same ports. The SSH command uses
`BatchMode`, `ExitOnForwardFailure`, and keepalive options. If the session
drops or a forwarded port is already in use, restart the command before
starting or relying on AI-backed features.

```bash
cp .env.example .env
npm run ai:tunnel

# In another terminal, local development:
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build --wait

# Open http://localhost:3000 (use localhost, not 127.0.0.1).
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:8000/api/health
curl -fsS http://localhost:8001/readyz
```

For production, use the production Compose file only with production HTTPS and
origin settings:

```bash
docker compose -f compose.yml --env-file .env up -d --build --wait
```

There is no public or credential fallback. A stopped tunnel fails closed;
restart `npm run ai:tunnel` to restore the AI-plane endpoints.

## Agents SDK Gov-Agent

Platform uses an OpenAI Agents SDK-based Gov-Agent for citizen-facing conversational AI.
The legacy LlamaIndex Gov-Agent has been replaced.

Key operations:

- [Agents SDK Gov-Agent Runbook](../../docs/operations/agents-sdk-gov-agent.md)
- Conversation and attachment retention is enforced by the platform API and
  its attachment worker.

## Commands

| Perintah        | Keterangan                                                |
| --------------- | --------------------------------------------------------- |
| `npm run dev`   | Development (dari workspace root `systems/platform/web/`) |
| `npm run build` | Build production                                          |
| `npm run lint`  | Lint                                                      |
| `npm test`      | Unit & integration tests                                  |

Related AI-plane commands (run from monorepo root):

```bash
scripts/ai-plane-release package --output /tmp/ai-plane-release.tar
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
scripts/ai-plane-release verify
scripts/ai-plane-release rollback <40-char-commit>
```

## Run Standalone

```bash
# Dari root monorepo
npm run dev:platform

# Atau langsung dengan Compose
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env up --build
```

## Key URLs

| Service                              | URL                                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| Platform web                         | `http://localhost:3000`                                                            |
| Web health                           | `http://localhost:3000/api/health`                                                 |
| Firecrawl API (via local SSH tunnel) | `http://host.docker.internal:13002` (containers) / `http://127.0.0.1:13002` (host) |

## Environment

```bash
cp systems/platform/.env.example systems/platform/.env
```

Isi nilai PostgreSQL, object storage, PPID MCP connection credentials, dan
Gov-Agent secret keys pada file `.env` yang telah disalin.

Platform stores the PPID MCP URL and credential in its encrypted connection
store. It does not hold the PPID Integration API token or any database
credential.

Lihat [Agents SDK Gov-Agent Runbook](../../docs/operations/agents-sdk-gov-agent.md)
untuk panduan setup.

## Database

Platform menggunakan PostgreSQL standalone. Migrasi dikelola sebagai TypeORM
migration di `systems/platform/api/src/database/migrations/` dan dijalankan
otomatis oleh container `platform-api` (`npm run migration:run`).

## Chat Attachment Orchestration

### Required Environment Variables

- `GOV_AGENT_ATTACHMENT_KEY` — 256-bit AES key (base64-encoded) for encrypting
  attachment originals and parsed artifacts. Required for both `platform-web`
  and `platform-attachment-worker`.

### Attachment State Model

Each attachment distinguishes **transport readiness** (can the original bytes
be decrypted?) from **context readiness** (can the model read the text?).

| Transport State | Meaning                                                                         |
| --------------- | ------------------------------------------------------------------------------- |
| `ready`         | Encrypted original stored; can be loaded for MCP dispatch or native image input |
| `uploading`     | Staging object exists but not yet encrypted                                     |

| Context State | Meaning                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `ready`       | Artifact parsed and encrypted; document text is readable                   |
| `pending`     | Parse job enqueued but not completed yet                                   |
| `failed`      | Parse job failed; original remains transport-ready; failure code is safe   |
| `unavailable` | MIME type is not parseable (images: context arrives as native input_image) |

### Worker Behavior

The `platform-attachment-worker` processes `parse_document` jobs:

1. Downloads encrypted original from the `attachments` bucket
2. Decrypts with `GOV_AGENT_ATTACHMENT_KEY` and purpose `original`
3. Submits to the LightRAG adapter parse-job API
4. Polls for completion, downloads parsed Markdown
5. Encrypts Markdown with purpose `artifact`
6. Stores ciphertext in `attachments` bucket under `artifacts/{conversationId}/{attachmentId}/markdown`
7. Completes the `agent_attachment_artifacts` row
8. Zeroes plaintext buffers in `finally`

Chat attachment parse jobs send `parseProfile=chat-fast`. The AI-plane routes
that profile to MinerU's `pipeline` backend with formula/table/image analysis
disabled, so the chat context path does not call the MinerU VLM. Knowledge-base
ingestion keeps its existing hybrid parser profile.

### Safe Retry Behavior

- Parse failures record a safe `safeFailureCode` (e.g., `QUALITY_FLOOR_NOT_MET`) and leave the original `ready`
- `retryProcessing` resets a retryable artifact to `pending` and enqueues `parse_document` again
- The original object is never changed back to `processing`

### Review-Lock and Confirmation Invariant

1. Model calls `prepare_mcp_attachments` → policy validation + atomic `replace_attachment_review`
2. UI shows review: exact filename, MIME, size, field key, eligibility
3. Citizen accepts review → server calls `lock_attachment_review` before advancing to confirmation
4. Lock failure → review is rebuilt and re-presented
5. Citizen confirms → MCP dispatch loads only locked rows by `reviewVersion`
6. Bytes are cleared after success/error/unknown

### Transfer Modes

| Mode                                 | Current Status                                                                                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `direct`                             | Bytes inject into the MCP mutation call under the policy `fieldKey`. Schema-aware encoding: `{data, sha256, filename, mime_type}` (PPID shape) or `{contentBase64, checksum, filename, mimeType, byteSize}` (standard envelope). |
| `upload_intent` / `opaque_reference` | Fail closed with `TRANSFER_ADAPTER_UNAVAILABLE`. Adapter resolution requires a non-null `adapterPolicyRef`.                                                                                                                      |

### Republishing Service Skills

After changing document policy:

```bash
cd systems/platform/web
npx tsx scripts/bootstrap-ppid-mvp.ts --repackage
```

### Safe Diagnostics

Server logs never contain:

- Attachment content bytes
- Base64-encoded bodies
- `data:image` URLs
- Object refs or IVs
- Citizen display names beyond the durable conversation record
