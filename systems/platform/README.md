# Platform

Platform Layanan Publik berbasis AI dengan Gov-Agent concierge, agent management
workspace, dan PPID MCP adapter untuk integrasi dengan sistem PPID.

## Creator session shell

Skill Creator is an optional platform-web admin surface. Its transcript and
workspace are page-ephemeral; the one-replica/process-local registry sweeps
idle sessions every lima menit and expires them after 30 menit. The
platform-web image owns Bubblewrap/seccomp and `exec_shell`; the AI-plane does
not host a Creator sandbox or its fixtures. Restart loss is expected.

```bash
cd systems/platform/web
npm run verify:skill-creator
```

Use the [Skill Creator operations runbook](../../docs/operations/skill-creator.md)
for forced workflow revision SQL, security checks, and rollback. Fast rollback
sets `SKILL_CREATOR_ENABLED=false`; manual editing, validation, Save, and
Publish remain available. A full rollback redeploys the old source/image/config
and cannot restore lost ephemeral workspaces.

## Components

| Component | Tech | Port |
|---|---|---|---|
| Web app | Next.js | 3000 |
| Knowledge worker | Node.js | Profile: `worker` |
| Scraping worker | Node.js | Profile: `worker` — connects to AI-plane Firecrawl via Tailscale egress |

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

Knowledge and Web Scraping use one global Knowledge Space. Platform and
workspace portals see the same jobs and published sources; portal context is
authorization/provenance only. The irreversible maintenance-window procedure
is documented in [Global Knowledge Space Cutover](../../docs/operations/global-knowledge-space-cutover.md).

Platform does **not** host Firecrawl services. The five-service Firecrawl module
(`firecrawl-api`, `firecrawl-playwright`, `firecrawl-redis`, `firecrawl-rabbitmq`,
`firecrawl-postgres`) runs on the AI server and is owned by the AI-plane operator.

Platform runs only `platform-scraping-worker` (worker profile), which connects to
the AI-plane Firecrawl API via the private Tailscale egress proxy
(`ai-plane-tunnel`):

- Service URL: `http://ai-plane-tunnel:3002`
- private Tailscale egress mode; no public or Cloudflare fallback
- Firecrawl target fetches retain direct outbound mode (no egress proxy)
- Loopback-only port 3002 exposed on the AI server

Scrape Jobs are the only user-facing execution aggregate. There are no reusable
scrape configurations, schedules, recurring jobs, or Batch Scrape operations.
Full request options live only in `web_scrape_jobs.request_options` and are
permanently purged after accepted results are indexed (or immediately after Map
discovery persistence); failed/cancelled jobs retain them for one-click Retry.
Reviewed and indexed content becomes a Knowledge Item that exposes only
Publish/Unpublish. Browser traffic stays on authenticated same-origin Next.js
routes; Firecrawl, Tailscale egress, Storage, and LightRAG settings are
server-owned.
See [Firecrawl Admin Scraping](../../docs/operations/firecrawl-admin-scraping.md)
for operations and cutover runbook sections.

### AI-plane owner and collaborator setup

The owner deploys the host-networked AI-server Tailscale project through the
operator-only `ssh ai-server` configuration:

```bash
scripts/ai-plane-tailscale install
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml logs -f tailscale'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'
```

Share only this node. Grant the collaborator's actual email only TCP `19621`,
`3002`, and `11434`; exclude `22` and add no tag, subnet route, exit-node,
SSH, or Funnel capability. The operator SSH configuration is never mounted
into aggregate containers or distributed to collaborators.

Collaborators authenticate their own local Tailscale identity interactively:

```bash
cd /path/to/gemastik
cp .env.example .env
# Set AI_SERVER_TAILSCALE_FQDN to the shared node's .ts.net FQDN.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
# Complete the printed browser login and accept the machine share.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env

# Local development: rebuild development targets before starting the client.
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

Absent authentication, a revoked share, or a missing Grant leaves
`ai-plane-tunnel` unhealthy and fails closed. Restart/recreate may reuse the
named state volume; rollback must preserve it and must not run `down -v`.

### Local E2E

For E2E testing, use `scripts/firecrawl-e2e` which starts a self-contained
Firecrawl stack with fixture server, Playwright, Redis, RabbitMQ, and Postgres.
See [Firecrawl Admin Scraping](../../docs/operations/firecrawl-admin-scraping.md).

## Agents SDK Gov-Agent

Platform uses an OpenAI Agents SDK-based Gov-Agent for citizen-facing conversational AI.
The legacy LlamaIndex Gov-Agent has been replaced.

Key operations:
- [Agents SDK Gov-Agent Runbook](../../docs/operations/agents-sdk-gov-agent.md)
- Retention purge: `npm run retention:gov-agent`

## Commands

| Perintah | Keterangan |
|---|---|
| `npm run dev` | Development (dari workspace root `systems/platform/web/`) |
| `npm run build` | Build production |
| `npm run lint` | Lint |
| `npm test` | Unit & integration tests |
| `scripts/firecrawl-e2e` | Local Firecrawl E2E stack (start + automatic teardown) |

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

| Service | URL |
|---|---|
| Platform web | `http://localhost:3000` |
| Web health | `http://localhost:3000/api/health` |
| Firecrawl API (via Tailscale egress) | `http://ai-plane-tunnel:3002` |

## Environment

```bash
cp systems/platform/.env.example systems/platform/.env
```

Isi nilai Supabase URL, anon key, service role key, PPID MCP connection
credentials, dan Gov-Agent secret keys pada file `.env` yang telah disalin.

Platform stores the PPID MCP URL and credential in its encrypted connection
store. It does not hold the PPID Integration API token or any database
credential.

Lihat [Agents SDK Gov-Agent Runbook](../../docs/operations/agents-sdk-gov-agent.md)
untuk panduan setup.

## Database

Platform menggunakan Supabase sebagai database. Migrasi dikelola di
`systems/platform/web/supabase/migrations/` dan diaplikasikan melalui
Supabase CLI.

## Chat Attachment Orchestration

### Required Environment Variables

- `GOV_AGENT_ATTACHMENT_KEY` — 256-bit AES key (base64-encoded) for encrypting
  attachment originals and parsed artifacts. Required for both `platform-web`
  and `platform-attachment-worker`.

### Attachment State Model

Each attachment distinguishes **transport readiness** (can the original bytes
be decrypted?) from **context readiness** (can the model read the text?).

| Transport State | Meaning |
|---|---|
| `ready` | Encrypted original stored; can be loaded for MCP dispatch or native image input |
| `uploading` | Staging object exists but not yet encrypted |

| Context State | Meaning |
|---|---|
| `ready` | Artifact parsed and encrypted; document text is readable |
| `pending` | Parse job enqueued but not completed yet |
| `failed` | Parse job failed; original remains transport-ready; failure code is safe |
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

| Mode | Current Status |
|---|---|
| `direct` | Bytes inject into the MCP mutation call under the policy `fieldKey`. Schema-aware encoding: `{data, sha256, filename, mime_type}` (PPID shape) or `{contentBase64, checksum, filename, mimeType, byteSize}` (standard envelope). |
| `upload_intent` / `opaque_reference` | Fail closed with `TRANSFER_ADAPTER_UNAVAILABLE`. Adapter resolution requires a non-null `adapterPolicyRef`. |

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
