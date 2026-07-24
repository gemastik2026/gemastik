# LightRAG AI Data Plane Design

**Date:** 2026-07-24
**Status:** Approved design, pending implementation plan
**Scope:** Replace the LlamaIndex ingestion and retrieval implementation with a
production LightRAG data plane while preserving the existing Gov-Agent workflow,
privacy controls, streaming contract, Supabase control plane, and MCP boundary.

## Objective

The platform will use LightRAG for document processing, knowledge-graph and vector
indexing, retrieval, reranking, citations, and grounded answer generation.
LightRAG will replace only the RAG portion of the current implementation.

The existing LlamaIndex-based Gov-Agent workflow remains responsible for:

- conversational state and intent routing;
- consent, field collection, review, and confirmation;
- sensitive-value vault access;
- deterministic mutation authorization;
- streaming workflow events; and
- MCP tool invocation.

LightRAG must never receive NIK, citizen form values, vault contents, MCP
credentials, or raw PPID payloads.

The first production release must support:

- multiple institutions and agents with strict isolation;
- fewer than 1,000 documents initially;
- multimodal PDF understanding for tables, images, and diagrams;
- local models only;
- up to five concurrent interactive queries;
- a p95 response target of 20 seconds;
- availability-first, eventually consistent incremental indexing;
- an independently deployable AI data plane on the existing AI server; and
- access from the platform exclusively through the existing Cloudflare-backed SSH
  path.

## Existing Context

The monorepo currently contains:

- a Next.js platform application;
- a LlamaIndex TypeScript Gov-Agent implementation;
- Ollama-backed LLM and embedding adapters;
- Supabase vector storage;
- a knowledge worker;
- an MCP runtime; and
- a separate PPID system.

The current AI server has:

- two NVIDIA RTX 3090 GPUs with 24 GiB VRAM each;
- 32 GiB system RAM and 8 GiB swap;
- an AMD Ryzen 5 9600X;
- approximately 115 GiB free disk space;
- Docker 29.6.1 and Docker Compose 5.2.0;
- NVIDIA Container Toolkit 1.19.1;
- Ollama 0.21.0;
- selected models `gemma4:31b` and `qwen3:8b`; `qwen3:32b` is installed but is
  not part of this design's serving profile; and
- SSH access through `cloudflared access ssh`.

Ollama currently listens on all interfaces on port 11434. This is an existing
host-level condition. The implementation must document it but must not modify
Ollama, systemd, the firewall, SSH daemon configuration, Docker daemon
configuration, or any file outside the user's home directory.

## Decisions

### Selected integration approach

Use one internal FastAPI adapter built on LightRAG Core. The adapter maintains a
bounded cache of LightRAG instances keyed by opaque workspaces.

Each institution-agent pair has one stable workspace:

```text
workspace = HMAC(workspace_secret, institution_id + ":" + agent_id)
```

The platform derives the workspace. The browser and LLM cannot provide or alter
the institution, agent, workspace, query mode, or retrieval filter.

The adapter approach is selected because it:

- allows one deployment to serve many isolated workspaces;
- avoids one container per agent;
- permits server-derived workspace routing;
- retains LightRAG's storage and processing behavior; and
- exposes a narrow, versioned internal contract to TypeScript.

LightRAG must be pinned to audited commit
`950161873b5b6f133cc9c2913a0fd0e61120c207`. Upgrades require the complete
contract, isolation, multimodal, quality, and load suites.

### Rejected approaches

#### One LightRAG Server process per agent

This provides strong process-level isolation but scales containers, upgrades,
health checks, and GPU contention with the number of agents.

#### One shared workspace with tenant metadata

This is rejected because graph retrieval could merge entities and relationships
across agents. Metadata filtering alone is not a sufficient tenant boundary for
all graph traversal paths.

#### Permanent active/staging workspaces

This is rejected in favor of availability-first incremental indexing. The
platform accepts temporary staleness and does not require an atomic snapshot of
the latest publication.

## Architecture

```text
Citizen UI
    |
    v
Next.js Gov-Agent API
    |-- conversation ownership and privacy
    |-- published-agent and serving-source resolution
    |-- LlamaIndex workflow
    |-- deterministic consent and mutation policy
    |
    | internal HTTP through SSH tunnel
    v
Multi-tenant LightRAG Adapter
    |-- workspace derivation validation
    |-- query and indexing admission control
    |-- LightRAG Core instance cache
    |-- safe citation projection
    |
    +-- Ollama
    |     |-- gemma4:31b (EXTRACT, QUERY, and VLM)
    |     |-- qwen3:8b   (KEYWORD)
    |     `-- bge-m3     (embedding, 1024 dimensions)
    |
    +-- MinerU
    +-- vLLM: BAAI/bge-reranker-v2-m3
    `-- PostgreSQL 16.6+ with pgvector and Apache AGE
```

### Control plane

Supabase remains authoritative for:

- institutions, memberships, agents, skills, and publication data;
- knowledge sources and source revisions;
- agent-to-source scope;
- ingestion jobs, retries, and serving state;
- opaque LightRAG document mappings;
- conversations, messages, workflow snapshots, and audit metadata;
- sensitive-value vault records; and
- the serving status of each source.

### AI data plane

The AI data plane owns:

- original document processing;
- MinerU parse output and cache;
- multimodal descriptions;
- text chunks and embeddings;
- entity and relationship extraction;
- knowledge graphs;
- LightRAG document status and model cache;
- reranking; and
- grounded information answers.

The AI data plane is not authoritative for publication state or user access.

### PPID and MCP boundary

LightRAG has no PPID database access and cannot call mutation tools. Status
lookups and submissions continue through deterministic workflow handlers and the
existing MCP runtime.

## Model and Processing Profile

The production profile is:

| Role | Provider | Model | Policy |
|---|---|---|---|
| EXTRACT | Ollama | `gemma4:31b` | thinking disabled, context at least 32K |
| QUERY | Ollama | `gemma4:31b` | thinking enabled where supported |
| KEYWORD | Ollama | `qwen3:8b` | thinking disabled, latency optimized |
| VLM | Ollama | `gemma4:31b` | tables, images, and diagrams |
| Embedding | Ollama | `bge-m3` | 1024 dimensions, immutable after cutover |
| Reranker | vLLM | `BAAI/bge-reranker-v2-m3` | enabled by default |

LightRAG query mode is fixed to `mix`. The browser cannot select another mode.

The file-processing profile uses local MinerU for PDF and supported image-rich
formats, with image, table, and equation analysis enabled. Text-only formats may
use LightRAG's native or legacy parser according to an explicit extension rule.

The embedding model, dimension, asymmetric-prefix policy, storage types, and
workspace algorithm are immutable during normal operation. A future change
requires a separately approved migration design.

## Internal API

The adapter exposes only a versioned internal API:

```text
POST   /v1/workspaces/{workspaceKey}/documents
GET    /v1/workspaces/{workspaceKey}/documents/{documentKey}
DELETE /v1/workspaces/{workspaceKey}/documents/{documentKey}
POST   /v1/workspaces/{workspaceKey}/query/stream
GET    /health
GET    /ready
```

Every non-health request requires:

- a service credential;
- an HMAC request signature;
- a timestamp with a short acceptance window;
- a unique nonce with replay detection;
- a correlation identifier; and
- an idempotency key for document mutations.

The contract is stored in the monorepo `contracts/` directory and versioned
independently of the platform and AI-plane releases. The readiness response
includes:

- adapter API version;
- LightRAG commit;
- schema version;
- effective workspace/storage configuration;
- model names;
- embedding dimension and fingerprint;
- dependency health; and
- queue state.

## Ingestion and Source Lifecycle

### New source

1. The platform validates and stores the source in the existing control plane.
2. The knowledge worker claims an idempotent source-revision job.
3. URL sources are fetched by the platform's SSRF-safe downloader. The AI plane
   receives bytes and never fetches arbitrary user URLs.
4. The worker resolves every authorized institution-agent scope.
5. For each scope, it derives the opaque workspace and document keys.
6. The original bytes and safe metadata are uploaded to the adapter.
7. MinerU and the VLM process multimodal PDFs.
8. LightRAG extracts entities and relationships, embeds content, and writes the
   stable workspace.
9. The worker validates document status and retrieval probes.
10. Supabase marks the document revision as serving.

If ingestion fails, the existing workspace remains available and the job is
retried according to its failure classification.

### Revised source

The new revision is inserted before the old revision is removed:

1. Insert and validate the authorized new revision.
2. Mark it serving in the control plane.
3. Schedule deletion of the old revision.
4. Retry deletion asynchronously until it succeeds.

Old and new revisions may both be retrievable temporarily. This is an accepted
availability-first tradeoff.

### Source deactivation

Deactivation is asynchronous:

1. Change the control-plane state to `pending_deactivation`.
2. Delete the document from LightRAG.
3. Complete deactivation only after LightRAG confirms deletion.

Until deletion succeeds, the last good content remains serving. Operators can
observe and retry a stuck deactivation.

### Idempotency

A document mutation identity includes:

- institution;
- agent;
- source;
- revision;
- operation;
- content checksum; and
- pipeline configuration hash.

Replaying the same mutation returns the recorded outcome. Reusing an idempotency
key with different content fails closed.

## Query Flow

1. The API verifies the anonymous conversation binding.
2. The workflow sanitizes the citizen message and classifies intent.
3. Only an informational intent can enter the LightRAG path.
4. The server loads the published agent and serving-source scope.
5. The server derives the opaque workspace and signs the request.
6. The adapter runs `mix` retrieval with reranking and references enabled.
7. `gemma4:31b` produces the grounded answer inside LightRAG. There is no second
   answer-synthesis call.
8. The adapter returns answer deltas and opaque document references.
9. Next.js maps references through Supabase to safe source titles and locations.
10. Next.js verifies institution, agent, source, and serving state.
11. Valid tokens and citations are translated to the existing streaming
    Gov-Agent protocol.

The query path accepts stale serving revisions but never accepts another tenant
or agent. A citation-scope mismatch rejects the entire result and emits a safe
security event.

Status lookup and submission paths never call LightRAG.

## Availability, Concurrency, and Failures

### Admission control

- At most five interactive queries may run concurrently.
- At most one multimodal ingestion may run at a time.
- Query work has priority over indexing.
- Excess work receives `429` or `503` with `Retry-After`.
- Index and delete operations use exponential retry with jitter.
- Interactive queries are not automatically retried when doing so would violate
  the latency budget.

### Failure behavior

| Failure | Behavior |
|---|---|
| Invalid or unsupported document | Permanent job failure; last good content remains |
| Ollama, MinerU, reranker, or database unavailable during ingestion | Retryable job failure |
| Query timeout or SSH tunnel failure | Explicit fallback/handoff |
| Empty evidence | Grounded no-answer/fallback |
| Workspace or citation mismatch | Fail closed and record a security event |
| Failed old-revision cleanup | Continue serving; retry and alert |
| One workspace ingestion failure | Do not mutate other workspaces |

There is no runtime fallback to the former LlamaIndex RAG.

The single AI server remains a single point of failure. A second AI server and
high-availability failover are outside this scope.

## Security and Privacy

### Document hardening

- File type is checked by declared MIME type and magic bytes.
- File size, page count, image count, image size, and parse duration are bounded.
- Adapter and parser containers run non-root where supported.
- Containers use read-only root filesystems, dropped Linux capabilities,
  `no-new-privileges`, PID limits, memory limits, and bounded temporary storage.
- Temporary source files are deleted after completion or timeout.
- AI-plane services receive no Supabase credentials and cannot access Supabase
  directly.

### Logging

Logs and metrics must not contain:

- source contents;
- citizen messages;
- retrieved chunks;
- generated answers;
- prompts;
- PII;
- credentials;
- raw model payloads; or
- raw workspace keys.

Correlation identifiers and hashed tenant identifiers are allowed.

### SSH and Cloudflare

The platform reaches the AI server through the existing Cloudflare Access
hostname and SSH:

```sshconfig
Host ai-server
    HostName ssh-ai.ebruar.my.id
    User faishal
    Port 22
    IdentityFile ~/.ssh/ai_server
    IdentitiesOnly yes
    ProxyCommand <user-home>/gemastik-ai-plane/bin/cloudflared-ssh-proxy %h
```

No server-side Cloudflare Tunnel, SSH daemon, firewall, or system service
configuration is changed.

## Independently Deployable AI Plane

### User-owned layout

All deployment state resides under the user's home directory:

```text
$HOME/gemastik-ai-plane/
|-- releases/<git-sha>/
|-- current -> releases/<git-sha>
|-- config/ai-plane.env
|-- data/postgres/
|-- data/lightrag/
|-- data/mineru/
|-- backups/
|-- logs/
|-- state/
|-- bin/cloudflared-ssh-proxy
|-- cloudflare-access/
`-- tools/
```

The deployment must not write to `/opt`, `/etc`, `.local/share`, another user's
directory, or host configuration. It must not create users or systemd units.

The existing user-level Docker access is used. Compose resources use the unique
project name:

```text
faishal-gemastik-ai-plane
```

### Compose ownership

The AI-plane Compose project owns:

- `lightrag-adapter`;
- `lightrag-postgres`;
- `mineru`;
- `vllm-reranker`; and
- `postgres-backup`.

Ollama remains the existing host-managed service.

Only the adapter publishes a port, bound to `127.0.0.1:9621`. Other containers
are reachable only on the AI-plane Docker network. Restart behavior uses Compose
`restart: unless-stopped`. Persistent services use explicit bind mounts under
`$HOME/gemastik-ai-plane/data`; they do not use anonymous or project-external
Docker volumes.

### Release process

The monorepo provides:

```text
./scripts/ai-plane-release deploy
./scripts/ai-plane-release status
./scripts/ai-plane-release logs
./scripts/ai-plane-release verify
./scripts/ai-plane-release stop
```

A deployment:

1. validates a committed source revision and contract compatibility;
2. archives only `systems/ai-plane/` and its versioned contracts;
3. calculates and verifies artifact checksums;
4. transfers the artifact through SSH;
5. extracts it into `$HOME/gemastik-ai-plane/releases/<git-sha>`;
6. builds images tagged by Git SHA;
7. validates the effective Compose configuration;
8. runs one-shot database migrations;
9. starts the uniquely named Compose project;
10. verifies storage, models, MinerU, reranker, isolation, and `mix` query health;
11. updates the `current` symlink only after verification; and
12. records Git SHA, image digests, LightRAG commit, schema version, and model
    fingerprints in a release manifest.

AI-plane deployment does not build or restart Next.js, MCP runtime, or PPID.

## Portable SSH and Cloudflare Bundle

### Current connection profile

The portable profile reproduces the existing connection:

```text
host alias: ai-server
hostname: ssh-ai.ebruar.my.id
user: faishal
port: 22
identity: ~/.ssh/ai_server
proxy: cloudflared access ssh --hostname %h
```

### Bundle

The export command creates one encrypted file outside the repository:

```text
ai-server-connection.tar.gpg
```

Its decrypted archive contains:

```text
ssh_config.template
known_hosts
identity
identity.pub
cloudflare-image.json
cloudflared-ssh-proxy.sh
manifest.sha256
manifest.sig
README.md
```

The complete archive, including the private key, is encrypted with GPG symmetric
AES-256 encryption. Export streams the tar archive directly into GPG and never
writes an unencrypted archive or another plaintext copy of the private key.
GPG obtains the bundle password interactively and never from an argument,
environment variable, or log.

Before encryption, the manifest is signed with the SSH identity and covers the
connection profile, known host key, private and public identity checksums,
wrapper, and Cloudflare image metadata. GPG's encrypted-container integrity
check protects the outer bundle; the signed manifest provides an additional
post-decryption consistency check.

### Dockerized Cloudflare client

The bundle does not contain a `cloudflared` binary. It pins:

```text
cloudflare/cloudflared:2026.6.1
sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283
```

Import requires Docker and GPG. It pulls the image by digest, verifies the
resolved digest, and installs a user-owned wrapper. The wrapper runs an
ephemeral container with:

- `--pull=never`;
- a read-only filesystem;
- all Linux capabilities dropped;
- `no-new-privileges`;
- standard input attached for SSH proxying; and
- `$HOME/gemastik-ai-plane/cloudflare-access` mounted for user-level Access
  session state.

The generated SSH config uses the absolute wrapper path. If Cloudflare Access
requires authentication, import runs the interactive login flow and stores the
session only in the target user's home.

### Import behavior

Import:

1. prompts for the GPG password;
2. decrypts into a permission-0700 temporary directory under the target user's
   home;
3. verifies manifest checksums and signature;
4. verifies the Cloudflare image digest;
5. confirms that the decrypted identity's public key matches `identity.pub`;
6. installs the identity with permission 0600 and the pinned known-host file
   under `~/.ssh`;
7. installs an `ai-server` SSH config include;
8. removes the complete temporary plaintext directory; and
9. verifies the Cloudflare-to-SSH path with a non-interactive command.

An existing conflicting identity or host alias is never overwritten unless the
operator passes an explicit replacement option. Replacement creates an
encrypted backup first.

Generated `ai-server-connection*.tar.gpg` bundles and any decrypted bundle
directory are excluded by repository ignore rules and must never be committed.

## Platform Tunnel

The platform Compose project contains two cooperating sidecars:

```text
ai-cloudflare-access
    |-- official cloudflare/cloudflared image pinned by digest
    `-- Cloudflare Access TCP proxy on internal port 2222

ai-plane-tunnel
    |-- OpenSSH connects to ai-cloudflare-access:2222
    |-- local :19621 -> ai-server:127.0.0.1:9621
    `-- local :11434 -> ai-server:127.0.0.1:11434
```

This avoids Docker-in-Docker. The portable host wrapper and the runtime Compose
services use the same pinned Cloudflare image metadata but invoke it in forms
appropriate to their environments.

The Cloudflare sidecar:

- runs `cloudflared access tcp` for `ssh-ai.ebruar.my.id`;
- exposes its listener only to the internal platform Compose network;
- uses the pinned `cloudflare/cloudflared` digest;
- mounts only the user-owned Cloudflare Access session directory, read-write so
  an interactive Access renewal can update its session; and
- publishes no host port.

The SSH sidecar:

- uses the externalized SSH identity and known-host profile;
- sets the original hostname as `HostKeyAlias` while connecting through the
  Cloudflare sidecar;
- is reachable only on the internal platform Compose network;
- publishes no host port;
- uses `ExitOnForwardFailure`;
- enables SSH keepalive;
- has a health check; and
- restarts automatically.

Next.js and the knowledge worker call the adapter through
`http://ai-plane-tunnel:19621`. Workflow and sandbox Ollama calls use
`http://ai-plane-tunnel:11434`.

## Hard Cutover

There is one final cutover with no dual-serving period, backend feature flag, or
runtime fallback.

### Before cutover

- Deploy and verify the independent AI plane.
- Index every active serving source into its target LightRAG workspace.
- Pass the complete acceptance suite.
- Take a pre-cutover database backup for disaster recovery only.

### Cutover release

1. Stop the old knowledge worker.
2. Deploy the LightRAG adapter client and incremental worker.
3. Route all informational RAG traffic to LightRAG.
4. Delete LlamaIndex ingestion, retrieval, and vector-store code.
5. Remove obsolete reindex scripts, environment variables, tests, and
   documentation.
6. Remove dependencies used only by the deleted LlamaIndex RAG.
7. Drop `llamaindex_nodes` and `knowledge_ingestion_batches`.
8. Retain only LlamaIndex components still required by the Gov-Agent workflow and
   Ollama integration.

After cutover, LightRAG failure produces explicit fallback/handoff. Restoring the
old release and pre-cutover database backup is a disaster-recovery operation,
not an available runtime path.

## Testing

### Unit and contract tests

- workspace derivation and HMAC validation;
- request signatures, time windows, nonce replay, and idempotency conflicts;
- TypeScript-to-FastAPI contract compatibility;
- safe citation mapping;
- retryable versus permanent failure classification;
- query and ingestion admission control; and
- Cloudflare/SSH bundle export and import without secret leakage.

### Integration tests

- text, URL, and PDF ingestion;
- tables, images, and diagrams through MinerU and VLM;
- incremental update and asynchronous cleanup;
- pending deactivation;
- `mix` retrieval and reranking;
- restart durability;
- tunnel recovery; and
- independent AI-plane deployment and rollback mechanics.

### Security tests

- zero cross-tenant or cross-agent contexts and citations;
- forged workspaces, stale signatures, and replayed requests rejected;
- oversized, malformed, MIME-spoofed, and parser-hostile files rejected;
- SSRF-safe URL ingestion;
- NIK and citizen fields absent from AI-plane calls, logs, graphs, and
  embeddings;
- no new externally published AI-plane port; and
- encrypted SSH bundle contains no plaintext identity.

### Golden RAG evaluation

Use at least 100 questions covering:

- specific facts;
- cross-document questions;
- tables;
- images and diagrams;
- no-evidence questions;
- adversarial prompts; and
- cross-tenant probes.

Acceptance thresholds:

- source recall at least 90%;
- multimodal answer accuracy at least 90%;
- every emitted citation belongs to the correct institution, agent, and serving
  source;
- no unsupported answer when evidence is absent; and
- zero tenant-isolation failures.

### Load and failure tests

- five concurrent interactive queries;
- p95 response time no more than 20 seconds;
- query service remains available when a new ingestion fails;
- MinerU or reranker failure does not corrupt existing knowledge;
- overload returns bounded backpressure;
- SSH tunnel recovers automatically;
- PostgreSQL backup restores into a clean environment; and
- logs and temporary files respect privacy and retention rules.

## Observability

Operational telemetry includes:

- SSH tunnel health and reconnect count;
- adapter readiness and dependency status;
- active query count and queue depth;
- ingestion queue and retry backlog;
- p50, p95, and p99 query latency;
- MinerU, embedding, extraction, reranking, and generation latency;
- GPU and VRAM utilization;
- serving-revision age;
- failed cleanup and pending deactivation age;
- workspace-cache size and eviction count;
- storage utilization and backup age; and
- safe error counts by component.

Tenant identifiers in telemetry are hashed. Alerts cover tunnel loss, repeated
scope violations, disk exhaustion risk, model unavailability, stale cleanup,
backup failure, and sustained p95 latency above 20 seconds.

## Source References

- [LightRAG README](https://github.com/HKUDS/LightRAG/blob/main/README.md)
- [LightRAG API Server](https://github.com/HKUDS/LightRAG/blob/main/docs/LightRAG-API-Server.md)
- [Role-Specific LLM Configuration](https://github.com/HKUDS/LightRAG/blob/main/docs/RoleSpecificLLMConfiguration.md)
- [File Processing Pipeline](https://github.com/HKUDS/LightRAG/blob/main/docs/FileProcessingPipeline.md)
- [Programming with LightRAG Core](https://github.com/HKUDS/LightRAG/blob/main/docs/ProgramingWithCore.md)
