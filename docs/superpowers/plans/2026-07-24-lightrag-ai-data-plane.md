# LightRAG AI Data Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the LlamaIndex ingestion, Supabase vector retrieval, and answer-synthesis path with an isolated, locally hosted LightRAG data plane while preserving the existing Gov-Agent workflow, privacy gates, MCP boundary, Supabase control plane, and version-1 NDJSON citizen stream.

**Architecture:** A FastAPI adapter embeds the audited LightRAG Core commit and owns one bounded-cache `LightRAG` instance per HMAC-derived institution-agent workspace. The Platform remains authoritative for publication and access: it uploads already-fetched bytes through a signed internal contract, records opaque workspace/document mappings in Supabase, validates references before relaying any answer token, and keeps status/submission traffic entirely on the deterministic MCP path. The AI plane is independently built and released under `$HOME/gemastik-ai-plane`, while Platform containers reach it only through Cloudflare Access and an internal SSH-forwarding sidecar.

**Tech Stack:** Python 3.13, FastAPI, Pydantic 2, LightRAG Core commit `950161873b5b6f133cc9c2913a0fd0e61120c207`, Ollama 0.21.0, `gemma4:31b`, `qwen3:8b`, `bge-m3` (1024 dimensions), MinerU, vLLM with `BAAI/bge-reranker-v2-m3`, PostgreSQL 16.6+ with pgvector and Apache AGE, Node.js 22, TypeScript 6, Next.js 16, retained LlamaIndex TypeScript workflow packages plus the existing direct Ollama gateway, Supabase, Vitest 4, Pytest, Docker 29.6.1, Docker Compose 5.2.0, OpenSSH, Cloudflare Access, and GPG.

## Global Constraints

- LightRAG replaces only document processing, indexing, retrieval, reranking, citations, and grounded informational answer generation.
- Existing LlamaIndex Gov-Agent workflow components continue to own conversational state, intent routing, consent, field collection, review, confirmation, sensitive-value vault access, deterministic mutation authorization, workflow streaming, and MCP invocation.
- LightRAG must never receive NIK, citizen form values, vault contents, MCP credentials, raw PPID payloads, arbitrary URL targets, or browser-selected scope.
- The first release supports multiple institutions and agents, fewer than 1,000 documents, multimodal PDFs, local models only, and up to five concurrent interactive queries.
- The p95 interactive response target is no more than 20 seconds.
- At most one multimodal ingestion runs at a time; query work has priority over new indexing work.
- Incremental indexing is availability-first and eventually consistent: a new revision is inserted and validated before the previous revision is deleted.
- A source remains serving during a stuck deactivation until LightRAG confirms deletion.
- Each institution-agent pair uses exactly `workspace = HMAC(workspace_secret, institution_id + ":" + agent_id)`.
- The workspace algorithm, storage types, embedding model, embedding dimension, and asymmetric-prefix policy are immutable during normal operation.
- LightRAG is pinned to audited commit `950161873b5b6f133cc9c2913a0fd0e61120c207`; any upgrade requires the complete contract, isolation, multimodal, quality, and load suites.
- Query mode is always `mix`; reranking and references are always enabled; neither the browser nor the LLM may select a mode or filter.
- EXTRACT, QUERY, and VLM use `gemma4:31b`; KEYWORD uses `qwen3:8b`; embeddings use `bge-m3` at exactly 1024 dimensions; reranking uses `BAAI/bge-reranker-v2-m3`.
- EXTRACT and KEYWORD thinking are disabled; EXTRACT context is at least 32K; QUERY thinking is enabled where supported.
- PDFs route through local MinerU with image, table, and equation analysis; `.txt`, `.md`, and `.markdown` use the explicit legacy/text-only parser rule.
- URL bytes are fetched only by the existing SSRF-safe Platform downloader; the AI plane never fetches a user URL.
- Every non-health adapter request requires a bearer service credential, HMAC signature, timestamp, unique nonce, correlation identifier, and an idempotency key for document mutations.
- Request signatures cover the method, raw path, SHA-256 body hash, timestamp, nonce, correlation identifier, opaque workspace key, idempotency key, and contract version. Institution and agent UUIDs never cross the adapter boundary.
- The adapter accepts timestamps within 60 seconds and retains nonce fingerprints for at least 5 minutes in PostgreSQL.
- Reusing an idempotency key with a different request hash fails closed with HTTP 409.
- Adapter logs and metrics contain no source content, citizen message, retrieved chunk, generated answer, prompt, PII, credential, raw model payload, or raw workspace key.
- The adapter emits references before answer tokens; Platform validates all references against institution, agent, source, revision, and serving state before forwarding the first token.
- A reference mismatch rejects the entire answer and records only a safe security event.
- Empty evidence yields a grounded no-answer; LightRAG, tunnel, or timeout failure yields the existing explicit fallback/handoff; there is no LlamaIndex RAG fallback.
- Only the adapter publishes an AI-plane port, bound to `127.0.0.1:9621`; PostgreSQL, MinerU, and vLLM publish no host ports.
- The AI-plane Compose project name is exactly `faishal-gemastik-ai-plane`.
- Every persistent service-data mount is an explicit bind mount below `$HOME/gemastik-ai-plane/data`; the backup service writes only to the approved sibling `backups/` directory. No anonymous or project-external data volumes are used.
- All deployment state stays below `$HOME/gemastik-ai-plane`; implementation does not write to `/opt`, `/etc`, `.local/share`, another user's directory, or host configuration and does not create users or systemd units.
- The implementation documents but does not change Ollama's existing `0.0.0.0:11434` listener, Ollama/systemd, firewall, SSH daemon, Docker daemon, NVIDIA runtime, or Cloudflare server configuration.
- The portable client image is exactly `cloudflare/cloudflared:2026.6.1@sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283`.
- The portable connection archive is encrypted with GPG symmetric AES-256; its password is read interactively and never from an argument, environment variable, file, or log.
- Production cutover has no dual-serving period, backend feature flag, or runtime fallback.
- The old `llamaindex_nodes` and `knowledge_ingestion_batches` tables are dropped only in the final cutover migration after backfill and the complete acceptance gate pass.
- The PPID application and MCP runtime receive no AI-plane changes and are never built, restarted, or granted to the AI plane.
- Supabase `public` control-plane tables enable RLS, revoke `anon` and `authenticated`, and receive explicit least-privilege `service_role` grants because new public tables are no longer guaranteed to be Data API-exposed automatically.
- Supabase lifecycle RPCs lock source, revision, mapping, and job rows in that consistent order and never hold a database transaction open across an adapter HTTP call.

---

## File Structure

### Versioned contract

- `contracts/lightrag-adapter-v1.openapi.yaml` — the only cross-language request, response, error, header, and NDJSON event contract.
- `contracts/fixtures/lightrag-adapter-v1/` — language-neutral valid/invalid signature, document, status, and query-stream fixtures.

### AI data plane

- `systems/ai-plane/pyproject.toml` — Python package, exact LightRAG VCS pin, runtime/test dependencies, Ruff, and Pytest settings.
- `systems/ai-plane/app/config.py` — strict environment profile and immutable pipeline fingerprint.
- `systems/ai-plane/app/contracts.py` — Pydantic request/response/event models matching the OpenAPI contract.
- `systems/ai-plane/app/mineru_compat.py` — pinned LightRAG/MinerU form compatibility that forces high-effort local hybrid parsing.
- `systems/ai-plane/app/security.py` — body hashing, request HMAC verification, workspace validation, nonce replay prevention, and mutation idempotency.
- `systems/ai-plane/app/admission.py` — five-query and one-ingestion admission control with query priority and `Retry-After`.
- `systems/ai-plane/app/models.py` — role-specific Ollama functions, immutable `bge-m3` embedding function, and vLLM reranker.
- `systems/ai-plane/app/instances.py` — bounded, lease-aware, async-safe LightRAG workspace cache.
- `systems/ai-plane/app/documents.py` — MIME/magic/limit validation, temporary-file lifecycle, LightRAG pipeline enqueue/status/delete translation, and opaque references.
- `systems/ai-plane/app/query.py` — fixed `mix` query, pre-token references, grounded no-answer, and token stream projection.
- `systems/ai-plane/app/telemetry.py` — safe metrics, dependency probes, queue/cache state, alerts, and redacting log filter.
- `systems/ai-plane/app/main.py` — FastAPI lifespan and the six approved routes.
- `systems/ai-plane/migrations/001_ai_plane_control.sql` — pgvector/AGE readiness, schema version, nonce ledger, and mutation result ledger.
- `systems/ai-plane/postgres/Dockerfile` — PostgreSQL 16.6 image with pinned pgvector and Apache AGE sources.
- `systems/ai-plane/mineru/Dockerfile` — local MinerU API image built from a pinned upstream source revision.
- `systems/ai-plane/mineru/mineru.json` — local-only MinerU policy with external downloads disabled.
- `systems/ai-plane/compose.yml` — adapter, PostgreSQL, MinerU, vLLM reranker, and backup services.
- `systems/ai-plane/.env.example` — production variable names and safe non-secret defaults.
- `systems/ai-plane/tests/` — unit, contract, integration, security, multimodal, isolation, load, failure, and restore tests.

### Supabase control plane and Platform integration

- `systems/platform/web/supabase/migrations/20260724120000_lightrag_control_plane.sql` — opaque mappings, serving lifecycle, deletion jobs, idempotent activation/deactivation RPCs, indexes, RLS, and grants.
- `systems/platform/web/supabase/migrations/20260724190000_lightrag_hard_cutover.sql` — final destructive removal of obsolete LlamaIndex vector objects after acceptance.
- `systems/platform/web/lib/lightrag/keys.ts` — canonical workspace/document HMAC derivation.
- `systems/platform/web/lib/lightrag/contracts.ts` — strict Zod schemas and exported TypeScript contract types.
- `systems/platform/web/lib/lightrag/signature.ts` — canonical signed request builder.
- `systems/platform/web/lib/lightrag/client.ts` — bounded adapter HTTP client and strict NDJSON reader.
- `systems/platform/web/lib/lightrag/citations.ts` — fail-closed Supabase reference projection.
- `systems/platform/web/lib/lightrag/lifecycle.ts` — per-scope document upload/status/delete orchestration.
- `systems/platform/web/lib/lightrag/information.ts` — one-call grounded LightRAG answer service with live token callback.
- `systems/platform/web/worker/knowledge-worker.ts` — retained lease and SSRF-safe byte acquisition, replaced ingestion/deletion execution.
- `systems/platform/web/lib/gov-agent/published-agent.ts` — serving document-key scope instead of LlamaIndex batch scope.
- `systems/platform/web/lib/gov-agent/workflow.ts` — informational callback and immediate token/citation event emission; deterministic paths remain unchanged.
- `systems/platform/web/lib/gov-agent/service.ts` — binds the LightRAG information callback to the existing NDJSON stream.
- `systems/platform/web/lib/sandbox/production.ts` and `lib/sandbox/orchestrator.ts` — use the same LightRAG grounded answer boundary for knowledge answers.
- `systems/platform/web/lib/env.ts`, `systems/platform/.env.example`, and Platform Compose files — immutable keys, adapter URL, signing credentials, and tunnel services.

### Connectivity, deployment, and operations

- `systems/platform/tunnel/Dockerfile` and `systems/platform/tunnel/entrypoint.sh` — hardened OpenSSH forwarder.
- `scripts/ai-server-connection` — encrypted export/import/verify workflow.
- `scripts/ai-plane-release` — deploy/status/logs/verify/stop release frontend.
- `systems/ai-plane/release/remote-release.sh` — user-home-only release extraction, migration, build, start, verify, manifest, and atomic symlink switch.
- `systems/ai-plane/release/verify-release.sh` — storage, model, parser, reranker, isolation, backup, and `mix` health gate.
- `docs/operations/lightrag-ai-plane.md` — architecture, prerequisites, Ollama listener condition, deployment, tunnel renewal, backup/restore, alerts, cutover, and disaster recovery.
- `docs/quality/lightrag-golden-evaluation.jsonl` — at least 100 versioned quality and adversarial cases.
- `scripts/verify-lightrag-cutover.mjs` — dead-code, dependency, config, schema, port, and secret-leak gate.

---

### Task 1: Freeze the Versioned Adapter Contract

**Files:**
- Create: `contracts/lightrag-adapter-v1.openapi.yaml`
- Create: `contracts/fixtures/lightrag-adapter-v1/query-stream.ndjson`
- Create: `contracts/fixtures/lightrag-adapter-v1/document-processed.json`
- Create: `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`
- Create: `systems/ai-plane/pyproject.toml`
- Create: `systems/ai-plane/app/__init__.py`
- Create: `systems/ai-plane/app/contracts.py`
- Create: `systems/ai-plane/tests/contract/test_openapi_contract.py`

**Interfaces:**
- Consumes: UUID correlation/nonce/idempotency identifiers and lowercase 64-character opaque workspace/document/checksum keys; institution and agent UUIDs remain Platform-only.
- Produces: `DocumentMetadata`, `DocumentMutationResponse`, `DocumentStatusResponse`, `QueryRequest`, `ReferenceEvent`, `TokenEvent`, `DoneEvent`, `ErrorResponse`, and required `X-Gemastik-*` headers in both Pydantic and Zod-compatible OpenAPI form.

- [ ] **Step 1: Add the language-neutral contract fixture before the schemas**

Create `contracts/fixtures/lightrag-adapter-v1/query-stream.ndjson`:

```jsonl
{"version":1,"type":"references","references":[{"referenceId":"1","documentKey":"4c9a3d04f59bd90a3178e49a68b6f2ced247001686f6820559770fe299bf3345"}]}
{"version":1,"type":"token","delta":"Informasi "}
{"version":1,"type":"token","delta":"ditemukan."}
{"version":1,"type":"done","finishReason":"stop"}
```

Create `contracts/fixtures/lightrag-adapter-v1/document-processed.json`:

```json
{
  "apiVersion": "1",
  "documentKey": "4c9a3d04f59bd90a3178e49a68b6f2ced247001686f6820559770fe299bf3345",
  "status": "processed",
  "contentChecksum": "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  "pipelineHash": "6a09e667bb67ae853c6ef372fe94f82b3e6c1fd7c4a7c0f39c5a0f2c3d4e5f60",
  "failure": null
}
```

- [ ] **Step 2: Write the failing TypeScript contract tests**

Create `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "../../..");
const contractPath = resolve(root, "contracts/lightrag-adapter-v1.openapi.yaml");
const fixture = (name: string) =>
  readFileSync(resolve(root, "contracts/fixtures/lightrag-adapter-v1", name), "utf8");

describe("LightRAG adapter v1 contract", () => {
  it("contains only the approved paths and mutation idempotency headers", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    expect(Object.keys(contract.paths).sort()).toEqual([
      "/health",
      "/ready",
      "/v1/workspaces/{workspaceKey}/documents",
      "/v1/workspaces/{workspaceKey}/documents/{documentKey}",
      "/v1/workspaces/{workspaceKey}/query/stream",
    ]);
    expect(
      contract.paths["/v1/workspaces/{workspaceKey}/documents"].post.parameters
        .map((parameter: { name: string }) => parameter.name),
    ).toContain("Idempotency-Key");
    expect(
      contract.paths["/v1/workspaces/{workspaceKey}/documents/{documentKey}"].delete.parameters
        .map((parameter: { name: string }) => parameter.name),
    ).toContain("Idempotency-Key");
  });

  it("fixes query mode server-side by exposing no mode or filter field", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    const properties = contract.components.schemas.QueryRequest.properties;
    expect(Object.keys(properties)).toEqual(["query"]);
    expect(contract.components.schemas.QueryRequest.additionalProperties).toBe(false);
  });

  it("places references before tokens in the shared NDJSON fixture", () => {
    const events = fixture("query-stream.ndjson").trim().split("\n").map(JSON.parse);
    expect(events[0]).toEqual({
      version: 1,
      type: "references",
      references: [{
        referenceId: "1",
        documentKey: "4c9a3d04f59bd90a3178e49a68b6f2ced247001686f6820559770fe299bf3345",
      }],
    });
    expect(events.at(-1)).toEqual({ version: 1, type: "done", finishReason: "stop" });
  });
});
```

- [ ] **Step 3: Run the TypeScript test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/contract/lightrag-adapter-contract.test.ts
```

Expected: FAIL with `ENOENT` for `contracts/lightrag-adapter-v1.openapi.yaml`.

- [ ] **Step 4: Create the complete OpenAPI contract**

Create `contracts/lightrag-adapter-v1.openapi.yaml`:

```yaml
openapi: 3.1.0
info:
  title: Gemastik LightRAG Adapter
  version: "1"
servers:
  - url: http://ai-plane-tunnel:19621
paths:
  /health:
    get:
      operationId: health
      responses:
        "200":
          description: Process liveness
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/HealthResponse"
  /ready:
    get:
      operationId: ready
      parameters:
        - $ref: "#/components/parameters/Authorization"
        - $ref: "#/components/parameters/Timestamp"
        - $ref: "#/components/parameters/Nonce"
        - $ref: "#/components/parameters/CorrelationId"
        - $ref: "#/components/parameters/WorkspaceHeader"
        - $ref: "#/components/parameters/Signature"
      responses:
        "200":
          description: Ready
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ReadinessResponse"
        "503":
          description: Not ready
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ReadinessResponse"
  /v1/workspaces/{workspaceKey}/documents:
    post:
      operationId: createDocument
      parameters:
        - $ref: "#/components/parameters/WorkspaceKey"
        - $ref: "#/components/parameters/Authorization"
        - $ref: "#/components/parameters/Timestamp"
        - $ref: "#/components/parameters/Nonce"
        - $ref: "#/components/parameters/CorrelationId"
        - $ref: "#/components/parameters/WorkspaceHeader"
        - $ref: "#/components/parameters/Signature"
        - $ref: "#/components/parameters/IdempotencyKey"
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              additionalProperties: false
              required: [metadata, file]
              properties:
                metadata:
                  type: string
                  description: JSON-encoded DocumentMetadata
                file:
                  type: string
                  format: binary
      responses:
        "202":
          description: Accepted or replayed mutation
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/DocumentMutationResponse"
        "400":
          $ref: "#/components/responses/BadRequest"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "409":
          $ref: "#/components/responses/Conflict"
        "413":
          $ref: "#/components/responses/TooLarge"
        "429":
          $ref: "#/components/responses/Overloaded"
        "503":
          $ref: "#/components/responses/Unavailable"
  /v1/workspaces/{workspaceKey}/documents/{documentKey}:
    get:
      operationId: getDocument
      parameters:
        - $ref: "#/components/parameters/WorkspaceKey"
        - $ref: "#/components/parameters/DocumentKey"
        - $ref: "#/components/parameters/Authorization"
        - $ref: "#/components/parameters/Timestamp"
        - $ref: "#/components/parameters/Nonce"
        - $ref: "#/components/parameters/CorrelationId"
        - $ref: "#/components/parameters/WorkspaceHeader"
        - $ref: "#/components/parameters/Signature"
      responses:
        "200":
          description: Document state
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/DocumentStatusResponse"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "404":
          $ref: "#/components/responses/NotFound"
    delete:
      operationId: deleteDocument
      parameters:
        - $ref: "#/components/parameters/WorkspaceKey"
        - $ref: "#/components/parameters/DocumentKey"
        - $ref: "#/components/parameters/Authorization"
        - $ref: "#/components/parameters/Timestamp"
        - $ref: "#/components/parameters/Nonce"
        - $ref: "#/components/parameters/CorrelationId"
        - $ref: "#/components/parameters/WorkspaceHeader"
        - $ref: "#/components/parameters/Signature"
        - $ref: "#/components/parameters/IdempotencyKey"
      responses:
        "202":
          description: Delete accepted or replayed
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/DocumentMutationResponse"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "404":
          $ref: "#/components/responses/NotFound"
        "409":
          $ref: "#/components/responses/Conflict"
        "429":
          $ref: "#/components/responses/Overloaded"
        "503":
          $ref: "#/components/responses/Unavailable"
  /v1/workspaces/{workspaceKey}/query/stream:
    post:
      operationId: queryStream
      parameters:
        - $ref: "#/components/parameters/WorkspaceKey"
        - $ref: "#/components/parameters/Authorization"
        - $ref: "#/components/parameters/Timestamp"
        - $ref: "#/components/parameters/Nonce"
        - $ref: "#/components/parameters/CorrelationId"
        - $ref: "#/components/parameters/WorkspaceHeader"
        - $ref: "#/components/parameters/Signature"
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/QueryRequest"
      responses:
        "200":
          description: NDJSON stream; references is first and done is last
          content:
            application/x-ndjson:
              schema:
                oneOf:
                  - $ref: "#/components/schemas/ReferenceEvent"
                  - $ref: "#/components/schemas/TokenEvent"
                  - $ref: "#/components/schemas/DoneEvent"
                  - $ref: "#/components/schemas/StreamErrorEvent"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "429":
          $ref: "#/components/responses/Overloaded"
        "503":
          $ref: "#/components/responses/Unavailable"
components:
  parameters:
    WorkspaceKey:
      in: path
      name: workspaceKey
      required: true
      schema: { $ref: "#/components/schemas/OpaqueKey" }
    DocumentKey:
      in: path
      name: documentKey
      required: true
      schema: { $ref: "#/components/schemas/OpaqueKey" }
    Authorization:
      in: header
      name: Authorization
      required: true
      schema: { type: string, pattern: "^Bearer [A-Za-z0-9._~-]{32,}$" }
    Timestamp:
      in: header
      name: X-Gemastik-Timestamp
      required: true
      schema: { type: string, pattern: "^[0-9]{10}$" }
    Nonce:
      in: header
      name: X-Gemastik-Nonce
      required: true
      schema: { type: string, format: uuid }
    CorrelationId:
      in: header
      name: X-Gemastik-Correlation-Id
      required: true
      schema: { type: string, format: uuid }
    WorkspaceHeader:
      in: header
      name: X-Gemastik-Workspace-Key
      required: true
      schema: { $ref: "#/components/schemas/OpaqueKey" }
    Signature:
      in: header
      name: X-Gemastik-Signature
      required: true
      schema: { type: string, pattern: "^v1=[a-f0-9]{64}$" }
    IdempotencyKey:
      in: header
      name: Idempotency-Key
      required: true
      schema: { type: string, format: uuid }
  schemas:
    OpaqueKey:
      type: string
      pattern: "^[a-f0-9]{64}$"
    HealthResponse:
      type: object
      additionalProperties: false
      required: [status]
      properties:
        status: { const: alive }
    DocumentMetadata:
      type: object
      additionalProperties: false
      required: [documentKey, filename, mediaType, contentChecksum, pipelineHash]
      properties:
        documentKey: { $ref: "#/components/schemas/OpaqueKey" }
        filename: { type: string, minLength: 1, maxLength: 180 }
        mediaType:
          enum: [application/pdf, text/plain, text/markdown, text/x-markdown, text/html]
        contentChecksum: { $ref: "#/components/schemas/OpaqueKey" }
        pipelineHash: { $ref: "#/components/schemas/OpaqueKey" }
    DocumentMutationResponse:
      type: object
      additionalProperties: false
      required: [apiVersion, documentKey, status, replayed]
      properties:
        apiVersion: { const: "1" }
        documentKey: { $ref: "#/components/schemas/OpaqueKey" }
        status: { enum: [pending, processing, processed, deleting, deleted, failed] }
        replayed: { type: boolean }
    Failure:
      type: object
      additionalProperties: false
      required: [code, retryable]
      properties:
        code:
          enum:
            - INVALID_DOCUMENT
            - UNSUPPORTED_MEDIA_TYPE
            - DOCUMENT_LIMIT_EXCEEDED
            - PARSER_UNAVAILABLE
            - MODEL_UNAVAILABLE
            - RERANKER_UNAVAILABLE
            - DATABASE_UNAVAILABLE
            - PROCESSING_TIMEOUT
            - PROCESSING_FAILED
        retryable: { type: boolean }
    DocumentStatusResponse:
      type: object
      additionalProperties: false
      required: [apiVersion, documentKey, status, contentChecksum, pipelineHash, failure]
      properties:
        apiVersion: { const: "1" }
        documentKey: { $ref: "#/components/schemas/OpaqueKey" }
        status: { enum: [pending, processing, processed, deleting, deleted, failed] }
        contentChecksum: { $ref: "#/components/schemas/OpaqueKey" }
        pipelineHash: { $ref: "#/components/schemas/OpaqueKey" }
        failure:
          oneOf:
            - $ref: "#/components/schemas/Failure"
            - type: "null"
    QueryRequest:
      type: object
      additionalProperties: false
      required: [query]
      properties:
        query: { type: string, minLength: 1, maxLength: 8000 }
    Reference:
      type: object
      additionalProperties: false
      required: [referenceId, documentKey]
      properties:
        referenceId: { type: string, pattern: "^[1-9][0-9]{0,3}$" }
        documentKey: { $ref: "#/components/schemas/OpaqueKey" }
    ReferenceEvent:
      type: object
      additionalProperties: false
      required: [version, type, references]
      properties:
        version: { const: 1 }
        type: { const: references }
        references:
          type: array
          maxItems: 100
          items: { $ref: "#/components/schemas/Reference" }
    TokenEvent:
      type: object
      additionalProperties: false
      required: [version, type, delta]
      properties:
        version: { const: 1 }
        type: { const: token }
        delta: { type: string, minLength: 1, maxLength: 4096 }
    DoneEvent:
      type: object
      additionalProperties: false
      required: [version, type, finishReason]
      properties:
        version: { const: 1 }
        type: { const: done }
        finishReason: { enum: [stop, no_evidence] }
    StreamErrorEvent:
      type: object
      additionalProperties: false
      required: [version, type, code, retryable]
      properties:
        version: { const: 1 }
        type: { const: error }
        code:
          enum: [QUERY_TIMEOUT, EMPTY_EVIDENCE, DEPENDENCY_UNAVAILABLE, INTERNAL_ERROR]
        retryable: { type: boolean }
    ErrorResponse:
      type: object
      additionalProperties: false
      required: [apiVersion, code, retryable, correlationId]
      properties:
        apiVersion: { const: "1" }
        code:
          enum:
            - INVALID_REQUEST
            - UNAUTHORIZED
            - SIGNATURE_INVALID
            - SIGNATURE_EXPIRED
            - NONCE_REPLAY
            - WORKSPACE_MISMATCH
            - IDEMPOTENCY_CONFLICT
            - NOT_FOUND
            - PAYLOAD_TOO_LARGE
            - OVERLOADED
            - DEPENDENCY_UNAVAILABLE
            - INVALID_DOCUMENT
            - UNSUPPORTED_MEDIA_TYPE
            - DOCUMENT_LIMIT_EXCEEDED
            - PARSER_UNAVAILABLE
            - MODEL_UNAVAILABLE
            - RERANKER_UNAVAILABLE
            - DATABASE_UNAVAILABLE
            - PROCESSING_TIMEOUT
            - PROCESSING_FAILED
        retryable: { type: boolean }
        correlationId: { type: string, format: uuid }
    ReadinessResponse:
      type: object
      additionalProperties: false
      required:
        - status
        - apiVersion
        - lightragCommit
        - schemaVersion
        - pipelineHash
        - workspace
        - storage
        - models
        - embedding
        - dependencies
        - queue
      properties:
        status: { enum: [ready, not_ready] }
        apiVersion: { const: "1" }
        lightragCommit: { const: 950161873b5b6f133cc9c2913a0fd0e61120c207 }
        schemaVersion: { type: integer, minimum: 1 }
        pipelineHash: { $ref: "#/components/schemas/OpaqueKey" }
        workspace:
          type: object
          additionalProperties: false
          required: [algorithm, cacheLimit, cacheSize]
          properties:
            algorithm: { const: hmac-sha256-v1 }
            cacheLimit: { type: integer, minimum: 1 }
            cacheSize: { type: integer, minimum: 0 }
        storage:
          type: object
          additionalProperties: false
          required: [kv, vector, graph, documentStatus]
          properties:
            kv: { const: PGKVStorage }
            vector: { const: PGVectorStorage }
            graph: { const: PGGraphStorage }
            documentStatus: { const: PGDocStatusStorage }
        models:
          type: object
          additionalProperties: false
          required: [extract, query, keyword, vlm, reranker]
          properties:
            extract: { const: "gemma4:31b" }
            query: { const: "gemma4:31b" }
            keyword: { const: "qwen3:8b" }
            vlm: { const: "gemma4:31b" }
            reranker: { const: "BAAI/bge-reranker-v2-m3" }
        embedding:
          type: object
          additionalProperties: false
          required: [model, dimensions, prefixPolicy, fingerprint]
          properties:
            model: { const: bge-m3 }
            dimensions: { const: 1024 }
            prefixPolicy: { const: none }
            fingerprint: { $ref: "#/components/schemas/OpaqueKey" }
        dependencies:
          type: object
          additionalProperties:
            type: string
            enum: [healthy, unhealthy]
        queue:
          type: object
          additionalProperties: false
          required: [activeQueries, waitingQueries, activeIngestions]
          properties:
            activeQueries: { type: integer, minimum: 0, maximum: 5 }
            waitingQueries: { type: integer, minimum: 0 }
            activeIngestions: { type: integer, minimum: 0, maximum: 1 }
  responses:
    BadRequest:
      description: Invalid request
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    Unauthorized:
      description: Authentication or signature rejected
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    Conflict:
      description: Idempotency or document conflict
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    NotFound:
      description: Document not found
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    TooLarge:
      description: Document bound exceeded
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    Overloaded:
      description: Admission limit reached
      headers:
        Retry-After:
          required: true
          schema: { type: integer, minimum: 1, maximum: 60 }
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
    Unavailable:
      description: Dependency unavailable
      headers:
        Retry-After:
          required: true
          schema: { type: integer, minimum: 1, maximum: 60 }
      content:
        application/json:
          schema: { $ref: "#/components/schemas/ErrorResponse" }
```

- [ ] **Step 5: Pin the Python package and write the Pydantic projection**

Create `systems/ai-plane/pyproject.toml`:

```toml
[build-system]
requires = ["setuptools==80.9.0", "wheel==0.46.1"]
build-backend = "setuptools.build_meta"

[project]
name = "gemastik-ai-plane"
version = "0.1.0"
requires-python = "==3.13.*"
dependencies = [
  "asyncpg==0.31.0",
  "fastapi==0.116.1",
  "httpx==0.28.1",
  "lightrag-hku[api,offline-storage,offline-llm] @ git+https://github.com/HKUDS/LightRAG.git@950161873b5b6f133cc9c2913a0fd0e61120c207",
  "nvidia-ml-py==13.580.82",
  "pydantic==2.11.7",
  "pydantic-settings==2.10.1",
  "pypdf==6.1.0",
  "python-magic==0.4.27",
  "python-multipart==0.0.20",
  "uvicorn==0.35.0",
]

[project.optional-dependencies]
test = [
  "jsonschema==4.25.1",
  "pytest==8.4.2",
  "pytest-asyncio==1.2.0",
  "pyyaml==6.0.3",
  "reportlab==4.4.4",
  "ruff==0.14.0",
]

[tool.pytest.ini_options]
asyncio_mode = "auto"
testpaths = ["tests"]

[tool.ruff]
target-version = "py313"
line-length = 100
```

Create an empty `systems/ai-plane/app/__init__.py`, then create `systems/ai-plane/app/contracts.py`:

```python
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

OpaqueKey = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DocumentMetadata(StrictModel):
    documentKey: OpaqueKey
    filename: Annotated[str, StringConstraints(min_length=1, max_length=180)]
    mediaType: Literal[
        "application/pdf", "text/plain", "text/markdown", "text/x-markdown", "text/html"
    ]
    contentChecksum: OpaqueKey
    pipelineHash: OpaqueKey


DocumentState = Literal["pending", "processing", "processed", "deleting", "deleted", "failed"]


class DocumentMutationResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    documentKey: OpaqueKey
    status: DocumentState
    replayed: bool = False


class Failure(StrictModel):
    code: Literal[
        "INVALID_DOCUMENT",
        "UNSUPPORTED_MEDIA_TYPE",
        "DOCUMENT_LIMIT_EXCEEDED",
        "PARSER_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "RERANKER_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED",
    ]
    retryable: bool


class DocumentStatusResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    documentKey: OpaqueKey
    status: DocumentState
    contentChecksum: OpaqueKey
    pipelineHash: OpaqueKey
    failure: Failure | None


class QueryRequest(StrictModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class Reference(StrictModel):
    referenceId: Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,3}$")]
    documentKey: OpaqueKey


class ReferenceEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["references"] = "references"
    references: list[Reference] = Field(max_length=100)


class TokenEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["token"] = "token"
    delta: Annotated[str, StringConstraints(min_length=1, max_length=4096)]


class DoneEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["done"] = "done"
    finishReason: Literal["stop", "no_evidence"]


class StreamErrorEvent(StrictModel):
    version: Literal[1] = 1
    type: Literal["error"] = "error"
    code: Literal["QUERY_TIMEOUT", "EMPTY_EVIDENCE", "DEPENDENCY_UNAVAILABLE", "INTERNAL_ERROR"]
    retryable: bool


class ErrorResponse(StrictModel):
    apiVersion: Literal["1"] = "1"
    code: Literal[
        "INVALID_REQUEST",
        "UNAUTHORIZED",
        "SIGNATURE_INVALID",
        "SIGNATURE_EXPIRED",
        "NONCE_REPLAY",
        "WORKSPACE_MISMATCH",
        "IDEMPOTENCY_CONFLICT",
        "NOT_FOUND",
        "PAYLOAD_TOO_LARGE",
        "OVERLOADED",
        "DEPENDENCY_UNAVAILABLE",
        "INVALID_DOCUMENT",
        "UNSUPPORTED_MEDIA_TYPE",
        "DOCUMENT_LIMIT_EXCEEDED",
        "PARSER_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "RERANKER_UNAVAILABLE",
        "DATABASE_UNAVAILABLE",
        "PROCESSING_TIMEOUT",
        "PROCESSING_FAILED",
    ]
    retryable: bool
    correlationId: UUID
```

- [ ] **Step 6: Write and run the Python contract test**

Create `systems/ai-plane/tests/contract/test_openapi_contract.py`:

```python
import json
from pathlib import Path

import yaml

from app.contracts import (
    DocumentStatusResponse,
    DoneEvent,
    QueryRequest,
    ReferenceEvent,
    TokenEvent,
)

ROOT = Path(__file__).resolve().parents[4]
FIXTURES = ROOT / "contracts" / "fixtures" / "lightrag-adapter-v1"


def test_python_models_accept_shared_fixtures() -> None:
    status = DocumentStatusResponse.model_validate_json(
        (FIXTURES / "document-processed.json").read_text()
    )
    assert status.status == "processed"

    lines = (FIXTURES / "query-stream.ndjson").read_text().strip().splitlines()
    ReferenceEvent.model_validate_json(lines[0])
    TokenEvent.model_validate_json(lines[1])
    DoneEvent.model_validate_json(lines[-1])


def test_query_model_rejects_browser_mode_and_filter() -> None:
    try:
        QueryRequest.model_validate({"query": "aturan", "mode": "global", "filter": {}})
    except ValueError:
        pass
    else:
        raise AssertionError("mode/filter must be rejected")


def test_openapi_commit_and_embedding_are_immutable() -> None:
    contract = yaml.safe_load(
        (ROOT / "contracts" / "lightrag-adapter-v1.openapi.yaml").read_text()
    )
    ready = contract["components"]["schemas"]["ReadinessResponse"]["properties"]
    assert ready["lightragCommit"]["const"] == "950161873b5b6f133cc9c2913a0fd0e61120c207"
    assert ready["embedding"]["properties"]["dimensions"]["const"] == 1024
    assert json.loads((FIXTURES / "document-processed.json").read_text())["apiVersion"] == "1"
```

Run:

```bash
python3.13 -m venv /tmp/gemastik-ai-plane-plan
/tmp/gemastik-ai-plane-plan/bin/pip install -e 'systems/ai-plane[test]'
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/contract/test_openapi_contract.py -q
npm test --workspace @gemastik/platform-web -- tests/contract/lightrag-adapter-contract.test.ts
```

Expected: both suites PASS; pip output shows LightRAG checked out at commit `950161873b5b6f133cc9c2913a0fd0e61120c207`.

- [ ] **Step 7: Commit the contract gate**

```bash
git add contracts/lightrag-adapter-v1.openapi.yaml contracts/fixtures/lightrag-adapter-v1 systems/ai-plane/pyproject.toml systems/ai-plane/app systems/ai-plane/tests/contract systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts
git commit -m "feat: freeze LightRAG adapter v1 contract"
```

### Task 2: Add the Supabase Serving and Cleanup Control Plane

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260724120000_lightrag_control_plane.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Create: `systems/platform/web/tests/unit/lightrag-control-plane-migration.test.ts`
- Create: `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`

**Interfaces:**
- Consumes: existing `knowledge_sources`, `knowledge_source_revisions`, `knowledge_jobs`, `agent_knowledge_scopes`, published `agents.active_version_id`, and existing service-role worker leases.
- Produces: `lightrag_document_mappings`; job operations `index_revision` and `delete_document`; serving states `not_serving`, `serving`, `pending_deactivation`, and `deactivated`; RPCs `activate_lightrag_revision(uuid,text,uuid[])`, `request_lightrag_source_deactivation(uuid,uuid,uuid)`, and `complete_lightrag_document_delete(uuid,text,uuid)`.

- [ ] **Step 1: Write the failing migration contract test**

Create `systems/platform/web/tests/unit/lightrag-control-plane-migration.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () => readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260724120000_lightrag_control_plane.sql"),
  "utf8",
).toLowerCase();

describe("LightRAG control-plane migration", () => {
  it("adds opaque mappings and availability-first lifecycle RPCs", () => {
    const sql = migration();
    expect(sql).toContain("create table public.lightrag_document_mappings");
    expect(sql).toContain("create or replace function public.activate_lightrag_revision");
    expect(sql).toContain("create or replace function public.request_lightrag_source_deactivation");
    expect(sql).toContain("create or replace function public.complete_lightrag_document_delete");
    expect(sql).toContain("for update skip locked");
  });

  it("keeps new public objects closed to browser roles", () => {
    const sql = migration();
    expect(sql).toContain("alter table public.lightrag_document_mappings enable row level security");
    expect(sql).toContain("revoke all on public.lightrag_document_mappings from public, anon, authenticated");
    expect(sql).toContain("grant select, insert, update, delete on public.lightrag_document_mappings to service_role");
    expect(sql).toContain("revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated");
  });

  it("does not drop the old vector tables before the cutover gate", () => {
    const sql = migration();
    expect(sql).not.toMatch(/drop table\s+(if exists\s+)?public\.(llamaindex_nodes|knowledge_ingestion_batches)/);
  });
});
```

- [ ] **Step 2: Run the migration contract and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-control-plane-migration.test.ts
```

Expected: FAIL with `ENOENT` for `20260724120000_lightrag_control_plane.sql`.

- [ ] **Step 3: Create the complete control-plane migration**

The Supabase CLI is not installed in this checkout, so retain the repository's timestamped migration convention and create `systems/platform/web/supabase/migrations/20260724120000_lightrag_control_plane.sql` with:

```sql
create type public.lightrag_document_state as enum (
  'pending', 'processing', 'processed', 'serving', 'deleting', 'deleted', 'failed'
);
create type public.knowledge_job_operation as enum ('index_revision', 'delete_document');
create type public.knowledge_serving_state as enum (
  'not_serving', 'serving', 'pending_deactivation', 'deactivated'
);

alter table public.knowledge_sources
  add column serving_state public.knowledge_serving_state not null default 'not_serving';
alter table public.knowledge_source_revisions
  add column serving_state public.knowledge_serving_state not null default 'not_serving';
alter table public.knowledge_jobs
  add column operation public.knowledge_job_operation not null default 'index_revision',
  add column mapping_id uuid,
  add column idempotency_key uuid not null default gen_random_uuid(),
  add column max_attempts integer default 3 check (max_attempts is null or max_attempts > 0);

alter table public.knowledge_jobs
  drop constraint knowledge_jobs_attempt_check,
  add constraint knowledge_jobs_attempt_check check (attempt >= 0);

update public.knowledge_sources
set serving_state = case when active_revision_id is null then 'not_serving' else 'serving' end;
update public.knowledge_source_revisions
set serving_state = case when activated_at is null then 'not_serving' else 'serving' end;
update public.knowledge_jobs set max_attempts = 3 where operation = 'index_revision';

alter table public.knowledge_jobs
  add constraint knowledge_jobs_idempotency_key_key unique (idempotency_key);

create table public.lightrag_document_mappings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  source_id uuid not null,
  revision_id uuid not null,
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  state public.lightrag_document_state not null default 'pending',
  adapter_status jsonb not null default '{}'::jsonb
    check (jsonb_typeof(adapter_status) = 'object'),
  last_error jsonb check (last_error is null or jsonb_typeof(last_error) = 'object'),
  serving_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_key, document_key),
  unique (agent_id, revision_id, pipeline_hash),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

alter table public.knowledge_jobs
  add constraint knowledge_jobs_mapping_fkey
  foreign key (mapping_id, institution_id)
  references public.lightrag_document_mappings(id, institution_id) on delete cascade,
  add constraint knowledge_jobs_operation_shape_check check (
    (operation = 'index_revision' and mapping_id is null and max_attempts is not null)
    or
    (operation = 'delete_document' and mapping_id is not null and max_attempts is null)
  );

create index lightrag_mappings_scope_state_idx
  on public.lightrag_document_mappings
  (institution_id, agent_id, state, source_id, revision_id);
create index lightrag_mappings_revision_idx
  on public.lightrag_document_mappings (revision_id, institution_id);
create index lightrag_mappings_source_idx
  on public.lightrag_document_mappings (source_id, institution_id);
create index lightrag_mappings_pending_delete_idx
  on public.lightrag_document_mappings (updated_at, id)
  where state = 'deleting';
create index knowledge_jobs_claim_lightrag_idx
  on public.knowledge_jobs (available_at, created_at, id)
  where status in ('pending', 'processing');
create index knowledge_jobs_mapping_idx
  on public.knowledge_jobs (mapping_id, institution_id)
  where mapping_id is not null;

alter table public.lightrag_document_mappings enable row level security;
revoke all on public.lightrag_document_mappings from public, anon, authenticated;
grant select, insert, update, delete on public.lightrag_document_mappings to service_role;

create or replace function public.claim_knowledge_job(
  worker_id text,
  lease_seconds integer default 90
)
returns setof public.knowledge_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
begin
  select j.* into candidate
  from public.knowledge_jobs j
  join public.knowledge_sources s
    on s.id = j.source_id and s.institution_id = j.institution_id
  join public.institutions i on i.id = j.institution_id
  where i.status = 'active'
    and j.available_at <= now()
    and (
      j.status = 'pending'
      or (j.status = 'processing' and j.lease_expires_at < now())
    )
    and (
      (j.operation = 'index_revision' and s.is_active and j.attempt < j.max_attempts)
      or
      (j.operation = 'delete_document' and s.serving_state in (
        'serving', 'pending_deactivation', 'deactivated'
      ))
    )
  order by
    case when j.operation = 'delete_document' then 1 else 0 end,
    j.available_at,
    j.created_at,
    j.id
  for update of s skip locked
  limit 1;

  if candidate.id is null then return; end if;

  select * into locked_source
  from public.knowledge_sources
  where id = candidate.source_id and institution_id = candidate.institution_id
  for update;

  perform 1
  from public.knowledge_source_revisions
  where id = candidate.revision_id and institution_id = candidate.institution_id
  for update;

  if candidate.mapping_id is not null then
    perform 1
    from public.lightrag_document_mappings
    where id = candidate.mapping_id and institution_id = candidate.institution_id
    for update;
  end if;

  select * into candidate
  from public.knowledge_jobs
  where id = candidate.id
  for update;

  if candidate.id is null
    or candidate.status not in ('pending', 'processing')
    or (candidate.status = 'processing' and candidate.lease_expires_at >= now())
  then
    return;
  end if;

  update public.knowledge_jobs
  set status = 'processing',
      attempt = candidate.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      started_at = coalesce(candidate.started_at, now()),
      error = null
  where id = candidate.id
  returning * into candidate;

  if candidate.operation = 'index_revision' then
    update public.knowledge_source_revisions
    set status = 'processing', error = null
    where id = candidate.revision_id and institution_id = candidate.institution_id;
    update public.knowledge_sources
    set status = case
      when active_revision_id is null then 'processing'::public.processing_status
      else 'ready'::public.processing_status
    end,
    last_error = null,
    updated_at = now()
    where id = candidate.source_id and institution_id = candidate.institution_id;
  else
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = candidate.mapping_id and institution_id = candidate.institution_id;
  end if;

  return next candidate;
end;
$$;

create or replace function public.fail_knowledge_job(
  job_id uuid,
  worker_id text,
  failure jsonb,
  retryable boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
  retry_delay integer;
begin
  select source_id, institution_id, revision_id, mapping_id, operation
  into target.source_id, target.institution_id, target.revision_id,
       target.mapping_id, target.operation
  from public.knowledge_jobs where id = job_id;
  if target.source_id is null then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  select * into locked_source
  from public.knowledge_sources
  where id = target.source_id and institution_id = target.institution_id
  for update;

  perform 1
  from public.knowledge_source_revisions
  where id = target.revision_id and institution_id = target.institution_id
  for update;

  if target.mapping_id is not null then
    perform 1
    from public.lightrag_document_mappings
    where id = target.mapping_id and institution_id = target.institution_id
    for update;
  end if;

  select * into target
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target.status <> 'processing'
    or target.lease_owner <> worker_id
    or target.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  retry_delay := least(3600, (2 ^ least(target.attempt, 10))::integer * 10)
    + floor(random() * 10)::integer;

  if target.operation = 'delete_document'
    or (retryable and target.attempt < target.max_attempts)
  then
    update public.knowledge_jobs
    set status = 'pending',
        progress = 0,
        available_at = now() + make_interval(secs => retry_delay),
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = target.id;
    return;
  end if;

  update public.knowledge_jobs
  set status = 'failed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      error = failure
  where id = target.id;

  if target.operation = 'index_revision' then
    update public.knowledge_source_revisions
    set status = 'failed', error = failure
    where id = target.revision_id and institution_id = target.institution_id;
    update public.knowledge_sources
    set status = case
      when active_revision_id is null then 'failed'::public.processing_status
      else 'ready'::public.processing_status
    end,
    last_error = failure,
    updated_at = now()
    where id = target.source_id and institution_id = target.institution_id;
  else
    update public.lightrag_document_mappings
    set state = 'deleting', last_error = failure, updated_at = now()
    where id = target.mapping_id and institution_id = target.institution_id;
  end if;
end;
$$;

create or replace function public.activate_lightrag_revision(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  mapping_count integer;
  scope_count integer;
  old_mapping record;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null or target_job.operation <> 'index_revision' then
    raise exception 'INDEX_JOB_NOT_FOUND';
  end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  select * into target_revision
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;

  perform 1
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
     or (
       mapping.institution_id = target_job.institution_id
       and mapping.source_id = target_job.source_id
       and mapping.revision_id <> target_job.revision_id
       and mapping.state = 'serving'
     )
  order by mapping.id
  for update;

  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.status <> 'processing'
    or target_job.lease_owner <> worker_id
    or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select count(*) into mapping_count
  from public.lightrag_document_mappings
  where id = any(expected_mapping_ids)
    and institution_id = target_job.institution_id
    and source_id = target_job.source_id
    and revision_id = target_job.revision_id
    and state = 'processed';
  if mapping_count <> cardinality(expected_mapping_ids) then
    raise exception 'LIGHTRAG_MAPPING_SET_INVALID';
  end if;

  select count(distinct scope.agent_id) into scope_count
  from public.agent_knowledge_scopes scope
  join public.agents agent
    on agent.id = scope.agent_id
   and agent.institution_id = scope.institution_id
  where scope.institution_id = target_job.institution_id
    and scope.source_id = target_job.source_id
    and agent.active_version_id is not null
    and agent.status = 'published';
  if scope_count <> mapping_count or exists (
    select 1
    from public.agent_knowledge_scopes scope
    join public.agents agent
      on agent.id = scope.agent_id
     and agent.institution_id = scope.institution_id
    where scope.institution_id = target_job.institution_id
      and scope.source_id = target_job.source_id
      and agent.active_version_id is not null
      and agent.status = 'published'
      and not exists (
        select 1
        from public.lightrag_document_mappings mapping
        where mapping.id = any(expected_mapping_ids)
          and mapping.agent_id = scope.agent_id
      )
  ) then
    raise exception 'LIGHTRAG_SCOPE_SET_CHANGED';
  end if;

  for old_mapping in
    select old.id, old.institution_id, old.source_id, old.revision_id
    from public.lightrag_document_mappings old
    join public.lightrag_document_mappings fresh
      on fresh.id = any(expected_mapping_ids)
     and fresh.agent_id = old.agent_id
    where old.source_id = target_job.source_id
      and old.institution_id = target_job.institution_id
      and old.state = 'serving'
      and old.revision_id <> target_job.revision_id
    order by old.id
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = old_mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      old_mapping.institution_id, old_mapping.source_id, old_mapping.revision_id,
      'delete_document', old_mapping.id,
      md5('delete-document:v1:' || old_mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  update public.lightrag_document_mappings
  set state = 'serving', serving_at = now(), last_error = null, updated_at = now()
  where id = any(expected_mapping_ids);
  update public.knowledge_source_revisions
  set status = 'ready', serving_state = 'serving', activated_at = now(), error = null
  where id = target_job.revision_id;
  update public.knowledge_source_revisions
  set serving_state = 'not_serving'
  where source_id = target_job.source_id
    and institution_id = target_job.institution_id
    and id <> target_job.revision_id
    and serving_state = 'serving';
  update public.knowledge_sources
  set active_revision_id = target_job.revision_id,
      status = 'ready',
      serving_state = 'serving',
      last_error = null,
      updated_at = now()
  where id = target_job.source_id and institution_id = target_job.institution_id;
  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;
end;
$$;

create or replace function public.request_lightrag_source_deactivation(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_source public.knowledge_sources%rowtype;
  mapping record;
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = actor_id
      and member.institution_id = target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  select * into target_source
  from public.knowledge_sources source
  where source.id = source_id
    and source.institution_id = target_institution_id
    and source.is_active
  for update;
  if target_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;

  update public.knowledge_sources
  set serving_state = 'pending_deactivation', updated_at = now()
  where id = target_source.id and institution_id = target_institution_id;

  perform 1
  from public.knowledge_source_revisions
  where institution_id = target_institution_id
    and knowledge_source_revisions.source_id = target_source.id
  order by id
  for update;

  for mapping in
    select id, revision_id
    from public.lightrag_document_mappings
    where institution_id = target_institution_id
      and lightrag_document_mappings.source_id = target_source.id
      and state in ('processed', 'serving', 'deleting')
    order by id
    for update
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      target_institution_id, target_source.id, mapping.revision_id,
      'delete_document', mapping.id,
      md5('delete-document:v1:' || mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  if not exists (
    select 1
    from public.lightrag_document_mappings
    where institution_id = target_institution_id
      and lightrag_document_mappings.source_id = target_source.id
      and state <> 'deleted'
  ) then
    update public.knowledge_source_revisions
    set serving_state = 'deactivated'
    where institution_id = target_institution_id
      and knowledge_source_revisions.source_id = target_source.id;
    update public.knowledge_sources
    set is_active = false,
        active_revision_id = null,
        status = 'ready',
        serving_state = 'deactivated',
        updated_at = now()
    where id = target_source.id and institution_id = target_institution_id;
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id, actor_id, 'knowledge.deactivation_requested',
    'knowledge_source', target_source.id::text, 'success', '{}'::jsonb
  );
end;
$$;

create or replace function public.complete_lightrag_document_delete(
  job_id uuid,
  worker_id text,
  mapping_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_mapping public.lightrag_document_mappings%rowtype;
  target_source public.knowledge_sources%rowtype;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null or target_job.mapping_id <> mapping_id then
    raise exception 'DELETE_JOB_NOT_FOUND';
  end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  perform 1
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;
  select * into target_mapping
  from public.lightrag_document_mappings
  where id = mapping_id and institution_id = target_job.institution_id
  for update;
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.status <> 'processing'
    or target_job.operation <> 'delete_document'
    or target_job.lease_owner <> worker_id
    or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'deleted', deleted_at = now(), last_error = null, updated_at = now()
  where id = target_mapping.id;
  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;

  if target_source.serving_state = 'pending_deactivation'
    and not exists (
      select 1
      from public.lightrag_document_mappings
      where source_id = target_source.id
        and institution_id = target_source.institution_id
        and state <> 'deleted'
    )
  then
    update public.knowledge_source_revisions
    set serving_state = 'deactivated'
    where source_id = target_source.id and institution_id = target_source.institution_id;
    update public.knowledge_sources
    set is_active = false,
        active_revision_id = null,
        status = 'ready',
        serving_state = 'deactivated',
        last_error = null,
        updated_at = now()
    where id = target_source.id and institution_id = target_source.institution_id;
  end if;
end;
$$;

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.request_lightrag_source_deactivation(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_lightrag_document_delete(uuid, text, uuid) from public, anon, authenticated;

grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;
grant execute on function public.activate_lightrag_revision(uuid, text, uuid[]) to service_role;
grant execute on function public.request_lightrag_source_deactivation(uuid, uuid, uuid) to service_role;
grant execute on function public.complete_lightrag_document_delete(uuid, text, uuid) to service_role;
```

- [ ] **Step 4: Regenerate the database types**

Run against the local Supabase database:

```bash
cd systems/platform/web
supabase db reset
supabase gen types typescript --local --schema public > /tmp/database.types.ts
cp /tmp/database.types.ts lib/supabase/database.types.ts
```

Expected: reset succeeds; `database.types.ts` contains `lightrag_document_mappings`, `activate_lightrag_revision`, `request_lightrag_source_deactivation`, and `complete_lightrag_document_delete`.

- [ ] **Step 5: Write lifecycle integration tests**

Create `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`:

```ts
import { afterEach, describe, expect, it } from "vitest";
import {
  adminClient,
  integrationEnabled,
  seedKnowledgeFixture,
} from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("LightRAG control-plane lifecycle", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("activates the new revision before scheduling old document deletion", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const oldMapping = crypto.randomUUID();
    const newMapping = crypto.randomUUID();

    await db.from("lightrag_document_mappings").insert([
      {
        id: oldMapping,
        institution_id: fixture.institutionId,
        agent_id: fixture.agentId,
        source_id: fixture.sourceId,
        revision_id: fixture.activeRevisionId,
        workspace_key: "a".repeat(64),
        document_key: "b".repeat(64),
        content_checksum: "c".repeat(64),
        pipeline_hash: "d".repeat(64),
        state: "serving",
      },
      {
        id: newMapping,
        institution_id: fixture.institutionId,
        agent_id: fixture.agentId,
        source_id: fixture.sourceId,
        revision_id: fixture.pendingRevisionId,
        workspace_key: "a".repeat(64),
        document_key: "e".repeat(64),
        content_checksum: "f".repeat(64),
        pipeline_hash: "1".repeat(64),
        state: "processed",
      },
    ]);

    const { data: claimed } = await db.rpc("claim_knowledge_job", {
      worker_id: "test-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.revision_id === fixture.pendingRevisionId);
    expect(job).toBeDefined();

    const { error } = await db.rpc("activate_lightrag_revision", {
      job_id: job!.id,
      worker_id: "test-worker",
      expected_mapping_ids: [newMapping],
    });
    expect(error).toBeNull();

    const { data: rows } = await db.from("lightrag_document_mappings")
      .select("id,state").in("id", [oldMapping, newMapping]).order("id");
    expect(rows).toEqual(expect.arrayContaining([
      { id: oldMapping, state: "deleting" },
      { id: newMapping, state: "serving" },
    ]));
    const { count } = await db.from("knowledge_jobs")
      .select("id", { count: "exact", head: true })
      .eq("mapping_id", oldMapping)
      .eq("operation", "delete_document");
    expect(count).toBe(1);
  });

  it("keeps a pending deactivation serving until its last delete completes", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const mappingId = crypto.randomUUID();
    await db.from("lightrag_document_mappings").insert({
      id: mappingId,
      institution_id: fixture.institutionId,
      agent_id: fixture.agentId,
      source_id: fixture.sourceId,
      revision_id: fixture.activeRevisionId,
      workspace_key: "2".repeat(64),
      document_key: "3".repeat(64),
      content_checksum: "4".repeat(64),
      pipeline_hash: "5".repeat(64),
      state: "serving",
    });

    expect((await db.rpc("request_lightrag_source_deactivation", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      source_id: fixture.sourceId,
    })).error).toBeNull();

    const pending = await db.from("knowledge_sources")
      .select("is_active,serving_state").eq("id", fixture.sourceId).single();
    expect(pending.data).toEqual({ is_active: true, serving_state: "pending_deactivation" });

    const { data: claimed } = await db.rpc("claim_knowledge_job", {
      worker_id: "delete-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.mapping_id === mappingId);
    expect(job).toBeDefined();
    expect((await db.rpc("complete_lightrag_document_delete", {
      job_id: job!.id,
      worker_id: "delete-worker",
      mapping_id: mappingId,
    })).error).toBeNull();

    const complete = await db.from("knowledge_sources")
      .select("is_active,serving_state,active_revision_id")
      .eq("id", fixture.sourceId).single();
    expect(complete.data).toEqual({
      is_active: false,
      serving_state: "deactivated",
      active_revision_id: null,
    });
  });
});
```

Add this concrete helper to `systems/platform/web/tests/integration/helpers/supabase.ts`:

```ts
export async function seedKnowledgeFixture(_options: { withPublishedAgent: true }) {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `lightrag-${suffix}@example.invalid`;
  const password = "Only-for-confirmed-development-42!";
  const { data: created, error: userError } = await db.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  if (userError) throw userError;
  const adminId = created.user.id;
  await db.from("profiles").upsert({ id: adminId, email });
  const { data: institution, error: institutionError } = await db
    .from("institutions")
    .insert({
      name: `LightRAG ${suffix}`,
      slug: `lightrag-${suffix}`,
      created_by: adminId,
    })
    .select("id")
    .single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });
  const { data: agent, error: agentError } = await db
    .from("agents")
    .insert({
      institution_id: institutionId,
      name: `LightRAG Agent ${suffix}`,
      created_by: adminId,
      updated_by: adminId,
      status: "published",
    })
    .select("id")
    .single();
  if (agentError) throw agentError;
  const { data: version, error: versionError } = await db
    .from("agent_versions")
    .insert({
      institution_id: institutionId,
      agent_id: agent.id,
      version_number: 1,
      snapshot: {},
      published_by: adminId,
      published_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (versionError) throw versionError;
  await db.from("agents").update({ active_version_id: version.id })
    .eq("id", agent.id).eq("institution_id", institutionId);
  const sourceId = crypto.randomUUID();
  await db.from("knowledge_sources").insert({
    id: sourceId,
    institution_id: institutionId,
    kind: "text",
    title: `Policy ${suffix}`,
    content_text: "Serving policy",
    created_by: adminId,
    status: "ready",
    is_active: true,
    serving_state: "serving",
  });
  const { data: active, error: activeError } = await db
    .from("knowledge_source_revisions")
    .insert({
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 1,
      status: "ready",
      serving_state: "serving",
      activated_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (activeError) throw activeError;
  const { data: pending, error: pendingError } = await db
    .from("knowledge_source_revisions")
    .insert({
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 2,
      status: "pending",
      serving_state: "not_serving",
    })
    .select("id")
    .single();
  if (pendingError) throw pendingError;
  await db.from("knowledge_sources").update({ active_revision_id: active.id })
    .eq("id", sourceId).eq("institution_id", institutionId);
  await db.from("agent_knowledge_scopes").insert({
    institution_id: institutionId,
    agent_id: agent.id,
    source_id: sourceId,
  });
  await db.from("knowledge_jobs").insert({
    institution_id: institutionId,
    source_id: sourceId,
    revision_id: pending.id,
    operation: "index_revision",
    max_attempts: 3,
  });
  return {
    adminId,
    institutionId,
    agentId: agent.id,
    sourceId,
    activeRevisionId: active.id,
    pendingRevisionId: pending.id,
    cleanup: async () => {
      await db.from("audit_events").delete().eq("institution_id", institutionId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}
```

- [ ] **Step 6: Run local database verification**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-control-plane-migration.test.ts
npm run test:integration --workspace @gemastik/platform-web -- tests/integration/lightrag-control-plane.test.ts
supabase db lint --local --level warning
supabase migration list --local
```

Expected: unit and integration tests PASS; database lint has no new warnings; the migration list contains `20260724120000`.

- [ ] **Step 7: Commit the control plane**

```bash
git add systems/platform/web/supabase/migrations/20260724120000_lightrag_control_plane.sql systems/platform/web/lib/supabase/database.types.ts systems/platform/web/tests/unit/lightrag-control-plane-migration.test.ts systems/platform/web/tests/integration/lightrag-control-plane.test.ts systems/platform/web/tests/integration/helpers/supabase.ts
git commit -m "feat: add LightRAG serving control plane"
```

### Task 3: Derive Opaque Keys and Sign Adapter Requests

**Files:**
- Create: `systems/platform/web/lib/lightrag/keys.ts`
- Create: `systems/platform/web/lib/lightrag/contracts.ts`
- Create: `systems/platform/web/lib/lightrag/signature.ts`
- Create: `systems/platform/web/tests/unit/lightrag-keys.test.ts`
- Create: `systems/platform/web/tests/unit/lightrag-signature.test.ts`
- Modify: `systems/platform/web/lib/env.ts`
- Modify: `systems/platform/.env.example`

**Interfaces:**
- Consumes: `institutionId`, `agentId`, `sourceId`, `revisionId`, `LIGHTRAG_WORKSPACE_SECRET`, and `LIGHTRAG_SIGNING_SECRET`.
- Produces: `deriveWorkspaceKey(input): string`, `deriveDocumentKey(input): string`, `canonicalSignatureInput(input): string`, `signAdapterRequest(input): SignedHeaders`, and strict Zod event/response types.

- [ ] **Step 1: Write failing deterministic key and signature tests**

Create `systems/platform/web/tests/unit/lightrag-keys.test.ts`:

```ts
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveDocumentKey, deriveWorkspaceKey } from "@/lib/lightrag/keys";

const secret = Buffer.alloc(32, 7).toString("base64");
const institutionId = "00000000-0000-4000-8000-000000000001";
const agentId = "00000000-0000-4000-8000-000000000002";
const sourceId = "00000000-0000-4000-8000-000000000003";
const revisionId = "00000000-0000-4000-8000-000000000004";

describe("opaque LightRAG keys", () => {
  it("implements the approved workspace formula exactly", () => {
    const expected = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`${institutionId}:${agentId}`)
      .digest("hex");
    expect(deriveWorkspaceKey({ secret, institutionId, agentId })).toBe(expected);
  });

  it("domain-separates stable revision document keys", () => {
    const first = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId });
    const second = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId });
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(deriveWorkspaceKey({ secret, institutionId, agentId }));
  });
});
```

Create `systems/platform/web/tests/unit/lightrag-signature.test.ts`:

```ts
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalSignatureInput, signAdapterRequest } from "@/lib/lightrag/signature";

describe("LightRAG request signatures", () => {
  it("signs the complete immutable request context", () => {
    const input = {
      method: "POST",
      path: "/v1/workspaces/" + "a".repeat(64) + "/query/stream",
      body: new TextEncoder().encode('{"query":"aturan"}'),
      timestamp: "1784871000",
      nonce: "00000000-0000-4000-8000-000000000005",
      correlationId: "00000000-0000-4000-8000-000000000006",
      workspaceKey: "a".repeat(64),
      idempotencyKey: "",
      signingSecret: Buffer.alloc(32, 9).toString("base64"),
      serviceToken: "s".repeat(40),
    };
    const canonical = canonicalSignatureInput(input);
    const expected = createHmac("sha256", Buffer.from(input.signingSecret, "base64"))
      .update(canonical).digest("hex");
    const headers = signAdapterRequest(input);
    expect(headers["X-Gemastik-Signature"]).toBe(`v1=${expected}`);
    expect(canonical.split("\n")).toHaveLength(9);
    expect(canonical).not.toContain(input.signingSecret);
  });
});
```

- [ ] **Step 2: Run both tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-keys.test.ts tests/unit/lightrag-signature.test.ts
```

Expected: FAIL because `@/lib/lightrag/keys` and `signature` do not exist.

- [ ] **Step 3: Implement exact key derivation**

Create `systems/platform/web/lib/lightrag/keys.ts`:

```ts
import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";

const uuid = z.uuid();

function key(secret: string) {
  const decoded = Buffer.from(secret, "base64");
  if (decoded.byteLength !== 32) throw new Error("LIGHTRAG_WORKSPACE_SECRET_INVALID");
  return decoded;
}

export function deriveWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  agentId: string;
}) {
  const institutionId = uuid.parse(input.institutionId);
  const agentId = uuid.parse(input.agentId);
  return createHmac("sha256", key(input.secret))
    .update(`${institutionId}:${agentId}`)
    .digest("hex");
}

export function deriveDocumentKey(input: {
  secret: string;
  institutionId: string;
  agentId: string;
  sourceId: string;
  revisionId: string;
}) {
  const fields = [
    uuid.parse(input.institutionId),
    uuid.parse(input.agentId),
    uuid.parse(input.sourceId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`document:v1:${fields.join(":")}`)
    .digest("hex");
}
```

- [ ] **Step 4: Implement strict TypeScript contract schemas**

Create `systems/platform/web/lib/lightrag/contracts.ts`:

```ts
import { z } from "zod";

export const opaqueKeySchema = z.string().regex(/^[a-f0-9]{64}$/);
export const documentMetadataSchema = z.object({
  documentKey: opaqueKeySchema,
  filename: z.string().min(1).max(180),
  mediaType: z.enum([
    "application/pdf", "text/plain", "text/markdown", "text/x-markdown", "text/html",
  ]),
  contentChecksum: opaqueKeySchema,
  pipelineHash: opaqueKeySchema,
}).strict();
export type DocumentMetadata = z.infer<typeof documentMetadataSchema>;

export const documentStateSchema = z.enum([
  "pending", "processing", "processed", "deleting", "deleted", "failed",
]);
export const documentMutationResponseSchema = z.object({
  apiVersion: z.literal("1"),
  documentKey: opaqueKeySchema,
  status: documentStateSchema,
  replayed: z.boolean(),
}).strict();
export const documentStatusResponseSchema = z.object({
  apiVersion: z.literal("1"),
  documentKey: opaqueKeySchema,
  status: documentStateSchema,
  contentChecksum: opaqueKeySchema,
  pipelineHash: opaqueKeySchema,
  failure: z.object({
    code: z.enum([
      "INVALID_DOCUMENT", "UNSUPPORTED_MEDIA_TYPE", "DOCUMENT_LIMIT_EXCEEDED",
      "PARSER_UNAVAILABLE", "MODEL_UNAVAILABLE", "RERANKER_UNAVAILABLE",
      "DATABASE_UNAVAILABLE", "PROCESSING_TIMEOUT", "PROCESSING_FAILED",
    ]),
    retryable: z.boolean(),
  }).strict().nullable(),
}).strict();

export const queryRequestSchema = z.object({
  query: z.string().trim().min(1).max(8000),
}).strict();

export const referenceSchema = z.object({
  referenceId: z.string().regex(/^[1-9][0-9]{0,3}$/),
  documentKey: opaqueKeySchema,
}).strict();
export type Reference = z.infer<typeof referenceSchema>;
export const adapterStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    version: z.literal(1),
    type: z.literal("references"),
    references: z.array(referenceSchema).max(100),
  }).strict(),
  z.object({
    version: z.literal(1),
    type: z.literal("token"),
    delta: z.string().min(1).max(4096),
  }).strict(),
  z.object({
    version: z.literal(1),
    type: z.literal("done"),
    finishReason: z.enum(["stop", "no_evidence"]),
  }).strict(),
  z.object({
    version: z.literal(1),
    type: z.literal("error"),
    code: z.enum(["QUERY_TIMEOUT", "EMPTY_EVIDENCE", "DEPENDENCY_UNAVAILABLE", "INTERNAL_ERROR"]),
    retryable: z.boolean(),
  }).strict(),
]);
export type AdapterStreamEvent = z.infer<typeof adapterStreamEventSchema>;

export const adapterErrorResponseSchema = z.object({
  apiVersion: z.literal("1"),
  code: z.enum([
    "INVALID_REQUEST", "UNAUTHORIZED", "SIGNATURE_INVALID", "SIGNATURE_EXPIRED",
    "NONCE_REPLAY", "WORKSPACE_MISMATCH", "IDEMPOTENCY_CONFLICT", "NOT_FOUND",
    "PAYLOAD_TOO_LARGE", "OVERLOADED", "DEPENDENCY_UNAVAILABLE", "INVALID_DOCUMENT",
    "UNSUPPORTED_MEDIA_TYPE", "DOCUMENT_LIMIT_EXCEEDED", "PARSER_UNAVAILABLE",
    "MODEL_UNAVAILABLE", "RERANKER_UNAVAILABLE", "DATABASE_UNAVAILABLE",
    "PROCESSING_TIMEOUT", "PROCESSING_FAILED",
  ]),
  retryable: z.boolean(),
  correlationId: z.uuid(),
}).strict();

export const readinessSchema = z.object({
  status: z.enum(["ready", "not_ready"]),
  apiVersion: z.literal("1"),
  lightragCommit: z.literal("950161873b5b6f133cc9c2913a0fd0e61120c207"),
  schemaVersion: z.number().int().min(1),
  pipelineHash: opaqueKeySchema,
  workspace: z.object({
    algorithm: z.literal("hmac-sha256-v1"),
    cacheLimit: z.number().int().positive(),
    cacheSize: z.number().int().nonnegative(),
  }).strict(),
  storage: z.object({
    kv: z.literal("PGKVStorage"),
    vector: z.literal("PGVectorStorage"),
    graph: z.literal("PGGraphStorage"),
    documentStatus: z.literal("PGDocStatusStorage"),
  }).strict(),
  models: z.object({
    extract: z.literal("gemma4:31b"),
    query: z.literal("gemma4:31b"),
    keyword: z.literal("qwen3:8b"),
    vlm: z.literal("gemma4:31b"),
    reranker: z.literal("BAAI/bge-reranker-v2-m3"),
  }).strict(),
  embedding: z.object({
    model: z.literal("bge-m3"),
    dimensions: z.literal(1024),
    prefixPolicy: z.literal("none"),
    fingerprint: opaqueKeySchema,
  }).strict(),
  dependencies: z.record(z.string(), z.enum(["healthy", "unhealthy"])),
  queue: z.object({
    activeQueries: z.number().int().min(0).max(5),
    waitingQueries: z.number().int().nonnegative(),
    activeIngestions: z.number().int().min(0).max(1),
  }).strict(),
}).strict();
```

- [ ] **Step 5: Implement canonical signing**

Create `systems/platform/web/lib/lightrag/signature.ts`:

```ts
import "server-only";
import { createHash, createHmac } from "node:crypto";

export type SignatureInput = {
  method: string;
  path: string;
  body: Uint8Array;
  timestamp: string;
  nonce: string;
  correlationId: string;
  workspaceKey: string;
  idempotencyKey: string;
  signingSecret: string;
  serviceToken: string;
};

export type SignedHeaders = {
  Authorization: string;
  "X-Gemastik-Timestamp": string;
  "X-Gemastik-Nonce": string;
  "X-Gemastik-Correlation-Id": string;
  "X-Gemastik-Workspace-Key": string;
  "X-Gemastik-Signature": string;
  "Idempotency-Key"?: string;
};

export function canonicalSignatureInput(input: SignatureInput) {
  return [
    input.method.toUpperCase(),
    input.path,
    createHash("sha256").update(input.body).digest("hex"),
    input.timestamp,
    input.nonce,
    input.correlationId,
    input.workspaceKey,
    input.idempotencyKey,
    "1",
  ].join("\n");
}

export function signAdapterRequest(input: SignatureInput): SignedHeaders {
  const secret = Buffer.from(input.signingSecret, "base64");
  if (secret.byteLength !== 32) throw new Error("LIGHTRAG_SIGNING_SECRET_INVALID");
  const signature = createHmac("sha256", secret)
    .update(canonicalSignatureInput(input))
    .digest("hex");
  return {
    Authorization: `Bearer ${input.serviceToken}`,
    "X-Gemastik-Timestamp": input.timestamp,
    "X-Gemastik-Nonce": input.nonce,
    "X-Gemastik-Correlation-Id": input.correlationId,
    "X-Gemastik-Workspace-Key": input.workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
    ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
  };
}
```

- [ ] **Step 6: Add strict server environment values**

Extend `serverSchema` and `serverEnv()` in `systems/platform/web/lib/env.ts`:

```ts
LIGHTRAG_ADAPTER_URL: z.string().url().refine(
  (value) => new URL(value).hostname === "ai-plane-tunnel",
  "LIGHTRAG_ADAPTER_URL must use the internal SSH tunnel",
),
LIGHTRAG_SERVICE_TOKEN: z.string().min(32),
LIGHTRAG_SIGNING_SECRET: z.string().refine(
  (value) => Buffer.from(value, "base64").byteLength === 32,
  "LIGHTRAG_SIGNING_SECRET must decode to 32 bytes",
),
LIGHTRAG_WORKSPACE_SECRET: z.string().refine(
  (value) => Buffer.from(value, "base64").byteLength === 32,
  "LIGHTRAG_WORKSPACE_SECRET must decode to 32 bytes",
),
```

and:

```ts
LIGHTRAG_ADAPTER_URL: process.env.LIGHTRAG_ADAPTER_URL,
LIGHTRAG_SERVICE_TOKEN: process.env.LIGHTRAG_SERVICE_TOKEN,
LIGHTRAG_SIGNING_SECRET: process.env.LIGHTRAG_SIGNING_SECRET,
LIGHTRAG_WORKSPACE_SECRET: process.env.LIGHTRAG_WORKSPACE_SECRET,
```

Add to `systems/platform/.env.example`:

```dotenv
LIGHTRAG_ADAPTER_URL=http://ai-plane-tunnel:19621
LIGHTRAG_SERVICE_TOKEN=replace-with-at-least-32-random-characters
LIGHTRAG_SIGNING_SECRET=replace-with-base64-encoded-32-byte-key
LIGHTRAG_WORKSPACE_SECRET=replace-with-base64-encoded-32-byte-key
```

- [ ] **Step 7: Run focused verification**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-keys.test.ts tests/unit/lightrag-signature.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: both unit files PASS and TypeScript reports no errors.

- [ ] **Step 8: Commit opaque routing and authentication inputs**

```bash
git add systems/platform/web/lib/lightrag systems/platform/web/lib/env.ts systems/platform/.env.example systems/platform/web/tests/unit/lightrag-keys.test.ts systems/platform/web/tests/unit/lightrag-signature.test.ts
git commit -m "feat: derive and sign LightRAG workspace requests"
```

### Task 4: Build the Immutable LightRAG Model and Storage Profile

**Files:**
- Create: `systems/ai-plane/app/config.py`
- Create: `systems/ai-plane/app/mineru_compat.py`
- Create: `systems/ai-plane/app/models.py`
- Create: `systems/ai-plane/tests/unit/test_config.py`
- Create: `systems/ai-plane/tests/unit/test_mineru_compat.py`
- Create: `systems/ai-plane/tests/unit/test_models.py`
- Create: `systems/ai-plane/.env.example`

**Interfaces:**
- Consumes: local Ollama at `AI_PLANE_OLLAMA_URL`, MinerU at `AI_PLANE_MINERU_URL`, vLLM at `AI_PLANE_RERANK_URL`, and PostgreSQL `POSTGRES_*` variables.
- Produces: immutable `Settings.pipeline_hash`, `Settings.embedding_fingerprint(model_digest)`, and `create_lightrag(workspace) -> LightRAG` configured with role-specific LLMs, 1024-dimensional embeddings, reranking, multimodal analysis, and four PostgreSQL storage classes.

- [ ] **Step 1: Write failing immutable-profile tests**

Create `systems/ai-plane/tests/unit/test_config.py`:

```python
import pytest

from app.config import Settings


def valid_env() -> dict[str, str]:
    return {
        "AI_PLANE_SERVICE_TOKEN": "s" * 40,
        "AI_PLANE_SIGNING_SECRET": "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
        "POSTGRES_PASSWORD": "p" * 32,
    }


def test_profile_is_immutable_and_local(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    settings = Settings()
    assert settings.extract_model == "gemma4:31b"
    assert settings.query_model == "gemma4:31b"
    assert settings.keyword_model == "qwen3:8b"
    assert settings.vlm_model == "gemma4:31b"
    assert settings.embedding_model == "bge-m3"
    assert settings.embedding_dimensions == 1024
    assert settings.query_mode == "mix"
    assert settings.parser_rules == "pdf:mineru-iteP,*:legacy-R"
    assert settings.mineru_local_backend == "hybrid-auto-engine"
    assert settings.mineru_hybrid_effort == "high"
    assert settings.mineru_local_image_analysis is True
    assert settings.mineru_enable_table is True
    assert settings.mineru_enable_formula is True
    assert settings.ollama_url.host == "host.docker.internal"
    assert len(settings.pipeline_hash) == 64


def test_remote_model_endpoint_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AI_PLANE_OLLAMA_URL", "https://models.example.com")
    with pytest.raises(ValueError, match="local or internal"):
        Settings()
```

Create `systems/ai-plane/tests/unit/test_mineru_compat.py`:

```python
from lightrag.parser.external.mineru.client import MinerURawClient

from app.mineru_compat import enforce_mineru_high_effort, force_high_effort


def test_high_effort_is_injected_without_mutating_other_fields() -> None:
    original = {
        "backend": "hybrid-auto-engine",
        "image_analysis": "true",
        "table_enable": "true",
        "formula_enable": "true",
    }
    result = force_high_effort(original)
    assert result == {**original, "effort": "high"}
    assert "effort" not in original


def test_pinned_lightrag_client_sends_high_effort() -> None:
    client = object.__new__(MinerURawClient)
    client.language = "id"
    client.local_backend = "hybrid-auto-engine"
    client.local_parse_method = "auto"
    client.enable_formula = True
    client.enable_table = True
    client.local_image_analysis = True
    client.local_start_page_id = 0
    client.local_end_page_id = 99999
    enforce_mineru_high_effort()
    enforce_mineru_high_effort()
    assert client._local_form_data()["effort"] == "high"
```

Create `systems/ai-plane/tests/unit/test_models.py`:

```python
from app.models import model_profile, normalize_reference


def test_model_profile_assigns_all_roles() -> None:
    profile = model_profile()
    assert profile == {
        "extract": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "query": {"model": "gemma4:31b", "thinking": True, "num_ctx": 32768},
        "keyword": {"model": "qwen3:8b", "thinking": False, "num_ctx": 32768},
        "vlm": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "embedding": {"model": "bge-m3", "dimensions": 1024, "prefix_policy": "none"},
        "reranker": {"model": "BAAI/bge-reranker-v2-m3"},
    }


def test_reference_projection_strips_parser_hint_and_extension() -> None:
    key = "a" * 64
    assert normalize_reference(f"/data/{key}.[mineru-iteP].pdf") == key
    assert normalize_reference(key) == key
```

- [ ] **Step 2: Run the focused Python tests and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest \
  systems/ai-plane/tests/unit/test_config.py \
  systems/ai-plane/tests/unit/test_mineru_compat.py \
  systems/ai-plane/tests/unit/test_models.py -q
```

Expected: collection fails because the profile modules do not exist.

- [ ] **Step 3: Implement the strict immutable settings**

Create `systems/ai-plane/app/config.py`:

```python
import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LIGHTRAG_COMMIT = "950161873b5b6f133cc9c2913a0fd0e61120c207"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="forbid")

    api_version: Literal["1"] = "1"
    schema_version: Literal[1] = 1
    service_token: SecretStr = Field(alias="AI_PLANE_SERVICE_TOKEN", min_length=32)
    signing_secret: SecretStr = Field(alias="AI_PLANE_SIGNING_SECRET")

    ollama_url: AnyHttpUrl = Field(
        default="http://host.docker.internal:11434", alias="AI_PLANE_OLLAMA_URL"
    )
    mineru_url: AnyHttpUrl = Field(default="http://mineru:8000", alias="AI_PLANE_MINERU_URL")
    rerank_url: AnyHttpUrl = Field(
        default="http://vllm-reranker:8000/v1/rerank", alias="AI_PLANE_RERANK_URL"
    )
    working_dir: Path = Field(default=Path("/var/lib/lightrag"), alias="AI_PLANE_WORKING_DIR")

    postgres_host: str = Field(default="lightrag-postgres", alias="POSTGRES_HOST")
    postgres_port: int = Field(default=5432, alias="POSTGRES_PORT")
    postgres_user: str = Field(default="lightrag", alias="POSTGRES_USER")
    postgres_password: SecretStr = Field(alias="POSTGRES_PASSWORD")
    postgres_database: str = Field(default="lightrag", alias="POSTGRES_DATABASE")
    postgres_max_connections: int = Field(default=20, ge=8, le=40)

    extract_model: Literal["gemma4:31b"] = "gemma4:31b"
    query_model: Literal["gemma4:31b"] = "gemma4:31b"
    keyword_model: Literal["qwen3:8b"] = "qwen3:8b"
    vlm_model: Literal["gemma4:31b"] = "gemma4:31b"
    embedding_model: Literal["bge-m3"] = "bge-m3"
    embedding_dimensions: Literal[1024] = 1024
    embedding_prefix_policy: Literal["none"] = "none"
    reranker_model: Literal["BAAI/bge-reranker-v2-m3"] = "BAAI/bge-reranker-v2-m3"
    query_mode: Literal["mix"] = "mix"
    parser_rules: Literal["pdf:mineru-iteP,*:legacy-R"] = "pdf:mineru-iteP,*:legacy-R"
    mineru_api_mode: Literal["local"] = Field(default="local", alias="MINERU_API_MODE")
    mineru_local_backend: Literal["hybrid-auto-engine"] = Field(
        default="hybrid-auto-engine", alias="MINERU_LOCAL_BACKEND"
    )
    mineru_hybrid_effort: Literal["high"] = "high"
    mineru_local_image_analysis: Literal[True] = Field(
        default=True, alias="MINERU_LOCAL_IMAGE_ANALYSIS"
    )
    mineru_enable_table: Literal[True] = Field(default=True, alias="MINERU_ENABLE_TABLE")
    mineru_enable_formula: Literal[True] = Field(default=True, alias="MINERU_ENABLE_FORMULA")
    workspace_cache_limit: int = Field(default=16, ge=1, le=128)
    query_limit: Literal[5] = 5
    ingestion_limit: Literal[1] = 1
    query_timeout_seconds: int = Field(default=20, ge=1, le=20)
    parse_timeout_seconds: int = Field(default=600, ge=60, le=900)
    max_file_bytes: Literal[20971520] = 20 * 1024 * 1024
    max_pdf_pages: Literal[500] = 500
    max_pdf_images: Literal[500] = 500
    max_image_pixels: Literal[25000000] = 25_000_000

    @field_validator("signing_secret")
    @classmethod
    def validate_base64_key(cls, value: SecretStr) -> SecretStr:
        import base64

        try:
            decoded = base64.b64decode(value.get_secret_value(), validate=True)
        except ValueError as error:
            raise ValueError("must be base64") from error
        if len(decoded) != 32:
            raise ValueError("must decode to 32 bytes")
        return value

    @field_validator("ollama_url", "mineru_url", "rerank_url")
    @classmethod
    def validate_internal_url(cls, value: AnyHttpUrl) -> AnyHttpUrl:
        allowed = {
            "localhost", "127.0.0.1", "host.docker.internal",
            "mineru", "vllm-reranker",
        }
        if value.host not in allowed:
            raise ValueError("model endpoints must be local or internal")
        return value

    @property
    def pipeline_hash(self) -> str:
        payload = {
            "lightrag_commit": LIGHTRAG_COMMIT,
            "storage": ["PGKVStorage", "PGVectorStorage", "PGGraphStorage", "PGDocStatusStorage"],
            "models": model_profile_values(self),
            "role_options": {
                "extract": {"thinking": False, "num_ctx": 32768},
                "query": {"thinking": True, "num_ctx": 32768},
                "keyword": {"thinking": False, "num_ctx": 32768},
                "vlm": {"thinking": False, "num_ctx": 32768},
                "reranker": {
                    "enabled": True,
                    "chunking": True,
                    "max_tokens_per_doc": 480,
                },
            },
            "parser_rules": self.parser_rules,
            "mineru": {
                "api_mode": self.mineru_api_mode,
                "local_backend": self.mineru_local_backend,
                "hybrid_effort": self.mineru_hybrid_effort,
                "image_analysis": self.mineru_local_image_analysis,
                "table": self.mineru_enable_table,
                "formula": self.mineru_enable_formula,
            },
            "query_mode": self.query_mode,
        }
        return hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()

    def embedding_fingerprint(self, model_digest: str) -> str:
        value = f"{self.embedding_model}:{model_digest}:1024:{self.embedding_prefix_policy}"
        return hashlib.sha256(value.encode()).hexdigest()


def model_profile_values(settings: Settings) -> dict[str, object]:
    return {
        "extract": settings.extract_model,
        "query": settings.query_model,
        "keyword": settings.keyword_model,
        "vlm": settings.vlm_model,
        "embedding": {
            "model": settings.embedding_model,
            "dimensions": settings.embedding_dimensions,
            "prefix_policy": settings.embedding_prefix_policy,
        },
        "reranker": settings.reranker_model,
    }


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
```

- [ ] **Step 4: Bridge the pinned LightRAG client to MinerU high effort**

Create `systems/ai-plane/app/mineru_compat.py`:

```python
from collections.abc import Mapping

from lightrag.parser.external.mineru.client import MinerURawClient

_ORIGINAL_LOCAL_FORM_DATA = MinerURawClient._local_form_data
_PATCH_MARKER = "_gemastik_high_effort"


def force_high_effort(form: Mapping[str, str]) -> dict[str, str]:
    return {**form, "effort": "high"}


def enforce_mineru_high_effort() -> None:
    current = MinerURawClient._local_form_data
    if getattr(current, _PATCH_MARKER, False):
        return

    def local_form_data(client: MinerURawClient) -> dict[str, str]:
        return force_high_effort(_ORIGINAL_LOCAL_FORM_DATA(client))

    setattr(local_form_data, _PATCH_MARKER, True)
    MinerURawClient._local_form_data = local_form_data
```

MinerU 3.4.4 treats `hybrid-auto-engine` as the compatibility alias for
`hybrid-engine` but defaults its new `effort` field to `medium`, which disables
image/chart analysis. The audited LightRAG client predates that form field.
Keep this narrow, idempotent shim pinned to the two recorded upstream commits;
the contract and multimodal suites must fail if a future upgrade makes it
unnecessary or incompatible.

- [ ] **Step 5: Implement the audited role/model factory**

Create `systems/ai-plane/app/models.py`:

```python
import re
from functools import partial
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from lightrag import LightRAG, RoleLLMConfig
from lightrag.llm.ollama import _ollama_model_if_cache, ollama_embed
from lightrag.rerank import cohere_rerank
from lightrag.utils import EmbeddingFunc

from app.config import Settings, get_settings
from app.mineru_compat import enforce_mineru_high_effort

OPAQUE_REFERENCE = re.compile(r"^([a-f0-9]{64})(?:\.\[[^\]]+\])?(?:\.[A-Za-z0-9]+)?$")


def model_profile() -> dict[str, dict[str, object]]:
    return {
        "extract": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "query": {"model": "gemma4:31b", "thinking": True, "num_ctx": 32768},
        "keyword": {"model": "qwen3:8b", "thinking": False, "num_ctx": 32768},
        "vlm": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "embedding": {"model": "bge-m3", "dimensions": 1024, "prefix_policy": "none"},
        "reranker": {"model": "BAAI/bge-reranker-v2-m3"},
    }


def normalize_reference(file_path: str) -> str:
    basename = Path(file_path).name
    match = OPAQUE_REFERENCE.fullmatch(basename)
    if match is None:
        raise ValueError("INVALID_LIGHTRAG_REFERENCE")
    return match.group(1)


def ollama_role(
    *,
    model: str,
    host: str,
    thinking: bool,
    timeout: int,
) -> Callable[..., Any]:
    async def complete(
        prompt: str,
        system_prompt: str | None = None,
        history_messages: list[dict[str, str]] | None = None,
        enable_cot: bool = False,
        **kwargs: Any,
    ) -> str | AsyncIterator[str]:
        options = dict(kwargs.pop("options", {}))
        options.update({"num_ctx": 32768, "temperature": 0.1})
        kwargs["think"] = thinking
        return await _ollama_model_if_cache(
            model,
            prompt,
            system_prompt=system_prompt,
            history_messages=history_messages or [],
            enable_cot=enable_cot and thinking,
            host=host,
            timeout=timeout,
            options=options,
            **kwargs,
        )

    return complete


def create_lightrag(workspace: str, settings: Settings | None = None) -> LightRAG:
    settings = settings or get_settings()
    enforce_mineru_high_effort()
    host = str(settings.ollama_url).rstrip("/")
    profile = model_profile()
    role_configs = {
        role: RoleLLMConfig(
            func=ollama_role(
                model=str(values["model"]),
                host=host,
                thinking=bool(values["thinking"]),
                timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
            ),
            max_async=1 if role in {"extract", "vlm"} else 5,
            timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
            metadata={
                "binding": "ollama",
                "model": values["model"],
                "host": host,
                "thinking": values["thinking"],
            },
        )
        for role, values in profile.items()
        if role in {"extract", "query", "keyword", "vlm"}
    }
    embedding = EmbeddingFunc(
        embedding_dim=1024,
        max_token_size=8192,
        model_name=settings.embedding_model,
        supports_asymmetric=False,
        func=partial(
            ollama_embed.func,
            embed_model=settings.embedding_model,
            host=host,
            query_prefix=None,
            document_prefix=None,
        ),
    )
    reranker = partial(
        cohere_rerank,
        model=settings.reranker_model,
        api_key="local-only",
        base_url=str(settings.rerank_url),
        enable_chunking=True,
        max_tokens_per_doc=480,
    )
    return LightRAG(
        working_dir=str(settings.working_dir / workspace),
        workspace=workspace,
        kv_storage="PGKVStorage",
        vector_storage="PGVectorStorage",
        graph_storage="PGGraphStorage",
        doc_status_storage="PGDocStatusStorage",
        llm_model_func=role_configs["extract"].func,
        llm_model_name=settings.extract_model,
        llm_model_kwargs={"host": host, "options": {"num_ctx": 32768}},
        role_llm_configs=role_configs,
        embedding_func=embedding,
        rerank_model_func=reranker,
        rerank_model_max_async=5,
        default_rerank_timeout=10,
        vector_db_storage_cls_kwargs={"cosine_better_than_threshold": 0.2},
        vlm_process_enable=True,
        max_parallel_insert=1,
        max_parallel_parse_mineru=1,
        max_parallel_analyze=1,
        addon_params={"language": "Indonesian"},
    )
```

This intentionally mirrors the audited commit's own role-specific Ollama builder, including its private `_ollama_model_if_cache` call. The commit pin and contract/quality suite are the compatibility boundary; do not substitute a differently shaped provider wrapper.

- [ ] **Step 6: Add the safe environment template**

Create `systems/ai-plane/.env.example`:

```dotenv
AI_PLANE_SERVICE_TOKEN=replace-with-at-least-32-random-characters
AI_PLANE_SIGNING_SECRET=replace-with-base64-encoded-32-byte-key
AI_PLANE_OLLAMA_URL=http://host.docker.internal:11434
AI_PLANE_MINERU_URL=http://mineru:8000
AI_PLANE_RERANK_URL=http://vllm-reranker:8000/v1/rerank
AI_PLANE_WORKING_DIR=/var/lib/lightrag
POSTGRES_HOST=lightrag-postgres
POSTGRES_PORT=5432
POSTGRES_USER=lightrag
POSTGRES_PASSWORD=replace-with-a-long-random-password
POSTGRES_DATABASE=lightrag
POSTGRES_MAX_CONNECTIONS=20
LIGHTRAG_PARSER=pdf:mineru-iteP,*:legacy-R
MINERU_API_MODE=local
MINERU_LOCAL_ENDPOINT=http://mineru:8000
MINERU_LOCAL_BACKEND=hybrid-auto-engine
MINERU_LOCAL_IMAGE_ANALYSIS=true
MINERU_ENABLE_TABLE=true
MINERU_ENABLE_FORMULA=true
MAX_PARALLEL_INSERT=1
MAX_PARALLEL_PARSE_MINERU=1
MAX_PARALLEL_ANALYZE=1
POSTGRES_VECTOR_INDEX_TYPE=HNSW
POSTGRES_HNSW_M=16
POSTGRES_HNSW_EF=200
```

- [ ] **Step 7: Run unit and static checks**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest \
  systems/ai-plane/tests/unit/test_config.py \
  systems/ai-plane/tests/unit/test_mineru_compat.py \
  systems/ai-plane/tests/unit/test_models.py -q
/tmp/gemastik-ai-plane-plan/bin/ruff check \
  systems/ai-plane/app/config.py \
  systems/ai-plane/app/mineru_compat.py \
  systems/ai-plane/app/models.py \
  systems/ai-plane/tests/unit
```

Expected: tests PASS and Ruff reports `All checks passed!`.

- [ ] **Step 8: Commit the immutable model profile**

```bash
git add systems/ai-plane/app/config.py systems/ai-plane/app/mineru_compat.py systems/ai-plane/app/models.py systems/ai-plane/.env.example systems/ai-plane/tests/unit
git commit -m "feat: configure audited local LightRAG profile"
```

### Task 5: Enforce Request Authentication, Replay Protection, and Idempotency

**Files:**
- Create: `systems/ai-plane/migrations/001_ai_plane_control.sql`
- Create: `systems/ai-plane/app/security.py`
- Create: `systems/ai-plane/tests/unit/test_security.py`
- Create: `systems/ai-plane/tests/integration/test_security_ledger.py`

**Interfaces:**
- Consumes: raw method/path/body and the headers defined in Task 1.
- Produces: `VerifiedRequest`, `SecurityVerifier.verify(...)`, `SecurityVerifier.begin_mutation(...)`, and `SecurityVerifier.finish_mutation(...)`; nonce and mutation ledgers persist across adapter restarts.

- [ ] **Step 1: Write failing signature and replay tests**

Create `systems/ai-plane/tests/unit/test_security.py`:

```python
import base64
import hashlib
import hmac
import json
import time
import uuid

import pytest

from app.security import SecurityError, SecurityVerifier


class MemoryLedger:
    def __init__(self) -> None:
        self.nonces: set[str] = set()

    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        if fingerprint in self.nonces:
            return False
        self.nonces.add(fingerprint)
        return True


def signed_request(
    *,
    body: bytes = b'{"query":"aturan"}',
    idempotency: str = "",
) -> tuple[dict[str, str], dict[str, object]]:
    secret = bytes([9]) * 32
    institution = "00000000-0000-4000-8000-000000000001"
    agent = "00000000-0000-4000-8000-000000000002"
    workspace = hmac.new(bytes([7]) * 32, f"{institution}:{agent}".encode(), "sha256").hexdigest()
    timestamp = str(int(time.time()))
    nonce = str(uuid.uuid4())
    correlation = str(uuid.uuid4())
    path = f"/v1/workspaces/{workspace}/query/stream"
    canonical = "\n".join([
        "POST", path, hashlib.sha256(body).hexdigest(), timestamp, nonce,
        correlation, workspace, idempotency, "1",
    ])
    signature = hmac.new(secret, canonical.encode(), "sha256").hexdigest()
    headers = {
        "authorization": f"Bearer {'s' * 40}",
        "x-gemastik-timestamp": timestamp,
        "x-gemastik-nonce": nonce,
        "x-gemastik-correlation-id": correlation,
        "x-gemastik-workspace-key": workspace,
        "x-gemastik-signature": f"v1={signature}",
        **({"idempotency-key": idempotency} if idempotency else {}),
    }
    config = {
        "service_token": "s" * 40,
        "signing_secret": base64.b64encode(secret).decode(),
    }
    return headers, {
        "method": "POST", "path": path, "workspace": workspace, "body": body, "config": config,
    }


@pytest.mark.asyncio
async def test_valid_request_claims_nonce_and_replay_fails() -> None:
    headers, request = signed_request()
    verifier = SecurityVerifier(MemoryLedger(), **request.pop("config"))
    verified = await verifier.verify(headers=headers, **request)
    assert verified.workspace_key == request["workspace"]
    with pytest.raises(SecurityError, match="NONCE_REPLAY"):
        await verifier.verify(headers=headers, **request)


@pytest.mark.asyncio
async def test_tampered_body_and_workspace_fail_closed() -> None:
    headers, request = signed_request()
    verifier = SecurityVerifier(MemoryLedger(), **request.pop("config"))
    with pytest.raises(SecurityError, match="SIGNATURE_INVALID"):
        await verifier.verify(headers=headers, **{**request, "body": b'{"query":"lain"}'})
    with pytest.raises(SecurityError, match="WORKSPACE_MISMATCH"):
        await verifier.verify(headers=headers, **{**request, "workspace": "f" * 64})


@pytest.mark.asyncio
async def test_fresh_nonce_retry_keeps_stable_mutation_hash() -> None:
    idempotency = "00000000-0000-4000-8000-000000000007"
    first_headers, first = signed_request(body=b"same mutation", idempotency=idempotency)
    second_headers, second = signed_request(body=b"same mutation", idempotency=idempotency)
    verifier = SecurityVerifier(MemoryLedger(), **first.pop("config"))
    second.pop("config")
    first_result = await verifier.verify(headers=first_headers, mutation=True, **first)
    second_result = await verifier.verify(headers=second_headers, mutation=True, **second)
    assert first_result.nonce != second_result.nonce
    assert first_result.request_hash == second_result.request_hash
```

- [ ] **Step 2: Run the unit test and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_security.py -q
```

Expected: collection fails because `app.security` does not exist.

- [ ] **Step 3: Create persistent security ledgers**

Create `systems/ai-plane/migrations/001_ai_plane_control.sql`:

```sql
create extension if not exists vector;
create extension if not exists age cascade;

create table if not exists gemastik_ai_plane_schema (
  singleton boolean primary key default true check (singleton),
  schema_version integer not null check (schema_version = 1),
  applied_at timestamptz not null default now()
);
insert into gemastik_ai_plane_schema (singleton, schema_version)
values (true, 1)
on conflict (singleton) do update set schema_version = excluded.schema_version;

create table if not exists gemastik_request_nonces (
  fingerprint text primary key check (fingerprint ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists gemastik_request_nonces_expiry_idx
  on gemastik_request_nonces (expires_at);

create table if not exists gemastik_mutation_results (
  idempotency_key uuid primary key,
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('running', 'completed')),
  status_code integer check (status_code is null or status_code between 200 and 599),
  response jsonb check (response is null or jsonb_typeof(response) = 'object'),
  lease_expires_at timestamptz not null default (now() + interval '2 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists gemastik_mutation_results_running_idx
  on gemastik_mutation_results (updated_at)
  where state = 'running';

revoke all on gemastik_ai_plane_schema, gemastik_request_nonces, gemastik_mutation_results
from public;
```

- [ ] **Step 4: Implement constant-time request verification and ledgers**

Create `systems/ai-plane/app/security.py`:

```python
import base64
import hashlib
import hmac
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from collections.abc import Callable
from typing import Any, Protocol

import asyncpg


class SecurityError(RuntimeError):
    def __init__(self, code: str, status_code: int = 401) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = status_code


class NonceLedger(Protocol):
    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool: ...


@dataclass(frozen=True)
class VerifiedRequest:
    workspace_key: str
    correlation_id: str
    nonce: str
    request_hash: str
    idempotency_key: str | None


class PostgresSecurityLedger:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    "delete from gemastik_request_nonces where expires_at < now()"
                )
                result = await connection.execute(
                    """
                    insert into gemastik_request_nonces (fingerprint, expires_at)
                    values ($1, to_timestamp($2))
                    on conflict do nothing
                    """,
                    fingerprint,
                    expires_at,
                )
                return result == "INSERT 0 1"

    async def begin_mutation(
        self, idempotency_key: str, request_hash: str
    ) -> tuple[str, int | None, dict[str, Any] | None]:
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    """
                    select request_hash, state, status_code, response, lease_expires_at
                    from gemastik_mutation_results
                    where idempotency_key = $1
                    for update
                    """,
                    uuid.UUID(idempotency_key),
                )
                if row:
                    if not hmac.compare_digest(row["request_hash"], request_hash):
                        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                    if row["state"] == "running" and row["lease_expires_at"] < datetime.now(UTC):
                        await connection.execute(
                            """
                            update gemastik_mutation_results
                            set lease_expires_at = now() + interval '2 minutes',
                                updated_at = now()
                            where idempotency_key = $1
                            """,
                            uuid.UUID(idempotency_key),
                        )
                        return "new", None, None
                    response = row["response"]
                    if isinstance(response, str):
                        response = json.loads(response)
                    return row["state"], row["status_code"], response
                await connection.execute(
                    """
                    insert into gemastik_mutation_results
                      (idempotency_key, request_hash, state)
                    values ($1, $2, 'running')
                    """,
                    uuid.UUID(idempotency_key),
                    request_hash,
                )
                return "new", None, None

    async def finish_mutation(
        self,
        idempotency_key: str,
        request_hash: str,
        status_code: int,
        response: dict[str, Any],
    ) -> None:
        async with self.pool.acquire() as connection:
            result = await connection.execute(
                """
                update gemastik_mutation_results
                set state = 'completed', status_code = $3, response = $4, updated_at = now()
                where idempotency_key = $1 and request_hash = $2
                """,
                uuid.UUID(idempotency_key),
                request_hash,
                status_code,
                json.dumps(response, separators=(",", ":")),
            )
        if result != "UPDATE 1":
            raise SecurityError("IDEMPOTENCY_CONFLICT", 409)


class SecurityVerifier:
    def __init__(
        self,
        ledger: NonceLedger,
        *,
        service_token: str,
        signing_secret: str,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.ledger = ledger
        self.service_token = service_token
        self.signing_secret = base64.b64decode(signing_secret, validate=True)
        self.clock = clock

    async def verify(
        self,
        *,
        method: str,
        path: str,
        workspace: str,
        body: bytes,
        headers: dict[str, str],
        mutation: bool = False,
    ) -> VerifiedRequest:
        authorization = headers.get("authorization", "")
        if not hmac.compare_digest(authorization, f"Bearer {self.service_token}"):
            raise SecurityError("UNAUTHORIZED")

        timestamp = headers.get("x-gemastik-timestamp", "")
        nonce = headers.get("x-gemastik-nonce", "")
        correlation = headers.get("x-gemastik-correlation-id", "")
        signed_workspace = headers.get("x-gemastik-workspace-key", "")
        signature = headers.get("x-gemastik-signature", "")
        idempotency = headers.get("idempotency-key", "")
        try:
            parsed_time = int(timestamp)
            uuid.UUID(nonce)
            uuid.UUID(correlation)
            if mutation:
                uuid.UUID(idempotency)
        except (ValueError, TypeError) as error:
            raise SecurityError("INVALID_REQUEST", 400) from error
        if abs(int(self.clock()) - parsed_time) > 60:
            raise SecurityError("SIGNATURE_EXPIRED")

        if len(signed_workspace) != 64 or any(
            character not in "0123456789abcdef" for character in signed_workspace
        ):
            raise SecurityError("INVALID_REQUEST", 400)
        if workspace and not hmac.compare_digest(signed_workspace, workspace):
            raise SecurityError("WORKSPACE_MISMATCH")

        body_hash = hashlib.sha256(body).hexdigest()
        canonical = "\n".join([
            method.upper(), path, body_hash, timestamp, nonce, correlation,
            signed_workspace, idempotency, "1",
        ])
        expected_signature = "v1=" + hmac.new(
            self.signing_secret, canonical.encode(), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(signature, expected_signature):
            raise SecurityError("SIGNATURE_INVALID")

        nonce_fingerprint = hashlib.sha256(
            f"{authorization}:{nonce}".encode()
        ).hexdigest()
        if not await self.ledger.claim_nonce(
            nonce_fingerprint, int(self.clock()) + 300
        ):
            raise SecurityError("NONCE_REPLAY")

        stable_request = "\n".join([
            method.upper(), path, body_hash, signed_workspace, idempotency, "1",
        ])
        return VerifiedRequest(
            workspace_key=signed_workspace,
            correlation_id=correlation,
            nonce=nonce,
            request_hash=hashlib.sha256(stable_request.encode()).hexdigest(),
            idempotency_key=idempotency or None,
        )
```

The signature remains replay-bound to timestamp, nonce, and correlation ID, while
`request_hash` deliberately excludes those rotating transport fields. A legitimate
retry can therefore reuse its idempotency key with a fresh signed nonce; changing
the method, path, body, workspace, contract version, or idempotency key still
fails closed.

- [ ] **Step 5: Add a real PostgreSQL replay/idempotency integration test**

Create `systems/ai-plane/tests/integration/test_security_ledger.py`:

```python
import hashlib
import os
import uuid

import asyncpg
import pytest

from app.security import PostgresSecurityLedger, SecurityError

pytestmark = pytest.mark.skipif(
    "AI_PLANE_TEST_DATABASE_URL" not in os.environ,
    reason="requires the Task 12 isolated PostgreSQL profile",
)


@pytest.mark.asyncio
async def test_nonce_and_idempotency_survive_new_ledger_instances() -> None:
    pool = await asyncpg.create_pool(os.environ["AI_PLANE_TEST_DATABASE_URL"])
    try:
        first = PostgresSecurityLedger(pool)
        second = PostgresSecurityLedger(pool)
        fingerprint = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
        assert await first.claim_nonce(fingerprint, 4_102_444_800)
        assert not await second.claim_nonce(fingerprint, 4_102_444_800)

        key = str(uuid.uuid4())
        request_hash = hashlib.sha256(b"same request").hexdigest()
        assert await first.begin_mutation(key, request_hash) == ("new", None, None)
        await first.finish_mutation(key, request_hash, 202, {"status": "pending"})
        assert await second.begin_mutation(key, request_hash) == (
            "completed", 202, {"status": "pending"},
        )
        with pytest.raises(SecurityError, match="IDEMPOTENCY_CONFLICT"):
            await second.begin_mutation(key, hashlib.sha256(b"different").hexdigest())
    finally:
        await pool.close()
```

- [ ] **Step 6: Run unit and database tests**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_security.py -q
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/integration/test_security_ledger.py -q
```

Expected: unit tests PASS and the database test is explicitly skipped. Task 12 reruns it against its loopback-only `55432` override; production Compose publishes no database port.

- [ ] **Step 7: Commit adapter request security**

```bash
git add systems/ai-plane/migrations/001_ai_plane_control.sql systems/ai-plane/app/security.py systems/ai-plane/tests/unit/test_security.py systems/ai-plane/tests/integration/test_security_ledger.py
git commit -m "feat: enforce AI plane request security"
```

### Task 6: Add Bounded Workspace Caching and Priority Admission

**Files:**
- Create: `systems/ai-plane/app/instances.py`
- Create: `systems/ai-plane/app/admission.py`
- Create: `systems/ai-plane/tests/unit/test_instances.py`
- Create: `systems/ai-plane/tests/unit/test_admission.py`

**Interfaces:**
- Consumes: `create_lightrag(workspace)` and `LightRAG.initialize_storages()` / `finalize_storages()`.
- Produces: `WorkspaceCache.acquire(workspace)` async context manager, `AdmissionController.query()` and `AdmissionController.ingestion()` async context managers, plus queue/cache snapshots for readiness.

- [ ] **Step 1: Write failing cache and admission tests**

Create `systems/ai-plane/tests/unit/test_instances.py`:

```python
import pytest

from app.instances import WorkspaceCache


class FakeRag:
    def __init__(self, workspace: str) -> None:
        self.workspace = workspace
        self.initialized = False
        self.finalized = False

    async def initialize_storages(self) -> None:
        self.initialized = True

    async def finalize_storages(self) -> None:
        self.finalized = True


@pytest.mark.asyncio
async def test_cache_reuses_and_evicts_only_unleased_instances() -> None:
    created: list[FakeRag] = []

    def factory(workspace: str) -> FakeRag:
        rag = FakeRag(workspace)
        created.append(rag)
        return rag

    cache = WorkspaceCache(limit=2, factory=factory)
    async with cache.acquire("a" * 64) as first:
        async with cache.acquire("a" * 64) as again:
            assert first is again
        async with cache.acquire("b" * 64):
            async with cache.acquire("c" * 64):
                assert cache.snapshot()["size"] == 3
        assert not first.finalized
    await cache.trim()
    assert cache.snapshot()["size"] == 2
    assert sum(item.finalized for item in created) == 1
```

Create `systems/ai-plane/tests/unit/test_admission.py`:

```python
import asyncio

import pytest

from app.admission import AdmissionController, AdmissionRejected


@pytest.mark.asyncio
async def test_only_five_queries_run_and_sixth_gets_retry_after() -> None:
    admission = AdmissionController(query_limit=5, ingestion_limit=1)
    all_entered = asyncio.Event()
    release = asyncio.Event()
    count = 0
    count_lock = asyncio.Lock()

    async def query() -> None:
        nonlocal count
        async with admission.query():
            async with count_lock:
                count += 1
                if count == 5:
                    all_entered.set()
            await release.wait()

    tasks = [asyncio.create_task(query()) for _ in range(5)]
    await all_entered.wait()
    with pytest.raises(AdmissionRejected) as rejected:
        async with admission.query():
            pass
    assert rejected.value.retry_after == 2
    release.set()
    await asyncio.gather(*tasks)


@pytest.mark.asyncio
async def test_waiting_query_prevents_new_ingestion_admission() -> None:
    admission = AdmissionController(query_limit=1, ingestion_limit=1)
    async with admission.query():
        with pytest.raises(AdmissionRejected):
            async with admission.ingestion():
                pass
```

- [ ] **Step 2: Run focused tests and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_instances.py systems/ai-plane/tests/unit/test_admission.py -q
```

Expected: collection fails because `app.instances` and `app.admission` do not exist.

- [ ] **Step 3: Implement the lease-aware LRU cache**

Create `systems/ai-plane/app/instances.py`:

```python
import asyncio
from collections import OrderedDict
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Callable

from app.models import create_lightrag


@dataclass
class Entry:
    rag: Any
    leases: int = 0


class WorkspaceCache:
    def __init__(self, limit: int, factory: Callable[[str], Any] = create_lightrag) -> None:
        self.limit = limit
        self.factory = factory
        self.entries: OrderedDict[str, Entry] = OrderedDict()
        self.lock = asyncio.Lock()
        self.workspace_locks: dict[str, asyncio.Lock] = {}
        self.workspace_users: dict[str, int] = {}
        self.evictions = 0

    @asynccontextmanager
    async def acquire(self, workspace: str):
        async with self.lock:
            workspace_lock = self.workspace_locks.setdefault(workspace, asyncio.Lock())
            self.workspace_users[workspace] = self.workspace_users.get(workspace, 0) + 1
        try:
            async with workspace_lock:
                async with self.lock:
                    entry = self.entries.get(workspace)
                if entry is None:
                    rag = self.factory(workspace)
                    await rag.initialize_storages()
                    entry = Entry(rag=rag)
                async with self.lock:
                    if workspace not in self.entries:
                        self.entries[workspace] = entry
                    entry.leases += 1
                    self.entries.move_to_end(workspace)
            try:
                yield entry.rag
            finally:
                async with self.lock:
                    entry.leases -= 1
                await self.trim()
        finally:
            async with self.lock:
                self.workspace_users[workspace] -= 1
                if self.workspace_users[workspace] == 0:
                    self.workspace_users.pop(workspace)
                    if workspace not in self.entries:
                        self.workspace_locks.pop(workspace, None)

    async def trim(self) -> None:
        victims: list[Entry] = []
        async with self.lock:
            for workspace, entry in list(self.entries.items()):
                if len(self.entries) <= self.limit:
                    break
                if entry.leases == 0:
                    victims.append(self.entries.pop(workspace))
                    if self.workspace_users.get(workspace, 0) == 0:
                        self.workspace_locks.pop(workspace, None)
                    self.evictions += 1
        for victim in victims:
            await victim.rag.finalize_storages()

    async def close(self) -> None:
        async with self.lock:
            if self.workspace_users or any(entry.leases for entry in self.entries.values()):
                raise RuntimeError("WORKSPACE_CACHE_BUSY")
            entries = list(self.entries.values())
            self.entries.clear()
            self.workspace_locks.clear()
            self.workspace_users.clear()
        for entry in entries:
            await entry.rag.finalize_storages()

    def snapshot(self) -> dict[str, int]:
        return {
            "limit": self.limit,
            "size": len(self.entries),
            "leased": sum(entry.leases for entry in self.entries.values()),
            "users": sum(self.workspace_users.values()),
            "evictions": self.evictions,
        }
```

- [ ] **Step 4: Implement bounded priority admission**

Create `systems/ai-plane/app/admission.py`:

```python
import asyncio
from contextlib import asynccontextmanager


class AdmissionRejected(RuntimeError):
    def __init__(self, code: str = "OVERLOADED", retry_after: int = 2) -> None:
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


class AdmissionController:
    def __init__(self, query_limit: int = 5, ingestion_limit: int = 1) -> None:
        self.query_limit = query_limit
        self.ingestion_limit = ingestion_limit
        self.active_queries = 0
        self.waiting_queries = 0
        self.active_ingestions = 0
        self.lock = asyncio.Lock()

    @asynccontextmanager
    async def query(self):
        async with self.lock:
            self.waiting_queries += 1
            if self.active_queries >= self.query_limit:
                self.waiting_queries -= 1
                raise AdmissionRejected(retry_after=2)
            self.waiting_queries -= 1
            self.active_queries += 1
        try:
            yield
        finally:
            async with self.lock:
                self.active_queries -= 1

    @asynccontextmanager
    async def ingestion(self):
        async with self.lock:
            if (
                self.active_ingestions >= self.ingestion_limit
                or self.active_queries > 0
                or self.waiting_queries > 0
            ):
                raise AdmissionRejected(retry_after=10)
            self.active_ingestions += 1
        try:
            yield
        finally:
            async with self.lock:
                self.active_ingestions -= 1

    def snapshot(self) -> dict[str, int]:
        return {
            "activeQueries": self.active_queries,
            "waitingQueries": self.waiting_queries,
            "activeIngestions": self.active_ingestions,
        }
```

- [ ] **Step 5: Run concurrency tests**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_instances.py systems/ai-plane/tests/unit/test_admission.py -q
```

Expected: all tests PASS; the cache test proves a leased entry may temporarily exceed the bound but is trimmed immediately after release.

- [ ] **Step 6: Commit bounded multi-workspace execution**

```bash
git add systems/ai-plane/app/instances.py systems/ai-plane/app/admission.py systems/ai-plane/tests/unit/test_instances.py systems/ai-plane/tests/unit/test_admission.py
git commit -m "feat: bound LightRAG workspace concurrency"
```

---

### Task 7: Build Validated Multimodal Document Ingestion

**Files:**
- Create: `systems/ai-plane/app/documents.py`
- Create: `systems/ai-plane/tests/unit/test_documents.py`
- Create: `systems/ai-plane/tests/integration/test_document_pipeline.py`

**Interfaces:**
- Consumes: `DocumentMetadata`, exact upload bytes, the leased workspace `LightRAG` instance, and the fixed filename parser rules.
- Produces: a deterministic LightRAG internal document ID, normalized adapter state, and references whose only external identifier is `documentKey`.

- [ ] **Step 1: Write failing validation, state, and deletion tests**

Create `systems/ai-plane/tests/unit/test_documents.py`:

```python
import asyncio
import hashlib
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from pypdf import PdfWriter

from app.admission import AdmissionController
from app.contracts import DocumentMetadata
from app.documents import (
    DocumentError,
    DocumentService,
    inspect_document,
    opaque_filename,
)

KEY = "a" * 64
CHECKSUM = hashlib.sha256(b"plain text").hexdigest()


def metadata(checksum: str = CHECKSUM) -> DocumentMetadata:
    return DocumentMetadata(
        documentKey=KEY,
        filename="policy.txt",
        mediaType="text/plain",
        contentChecksum=checksum,
        pipelineHash="b" * 64,
    )


def test_rejects_checksum_mismatch_and_pdf_page_limit(tmp_path: Path) -> None:
    with pytest.raises(DocumentError, match="INVALID_DOCUMENT"):
        inspect_document(b"plain text", metadata("c" * 64), 20_971_520, 500, 500, 25_000_000)

    pdf = tmp_path / "large.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    writer.add_blank_page(width=10, height=10)
    with pdf.open("wb") as output:
        writer.write(output)
    pdf_bytes = pdf.read_bytes()
    pdf_meta = DocumentMetadata(
        documentKey=KEY,
        filename="large.pdf",
        mediaType="application/pdf",
        contentChecksum=hashlib.sha256(pdf_bytes).hexdigest(),
        pipelineHash="b" * 64,
    )
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_document(pdf_bytes, pdf_meta, 20_971_520, 1, 500, 25_000_000)


def test_filename_is_opaque_and_preserves_only_the_validated_extension() -> None:
    assert opaque_filename(KEY, "application/pdf") == f"{KEY}.pdf"
    assert opaque_filename(KEY, "text/plain") == f"{KEY}.txt"


@pytest.mark.asyncio
async def test_enqueue_poll_and_delete_translate_the_lightrag_state(tmp_path: Path) -> None:
    rag = AsyncMock()
    rag.workspace = "f" * 64
    rag.doc_status.get_by_id.side_effect = [
        {"status": "pending"},
        {"status": "processed", "chunks_list": ["chunk-1"]},
        None,
    ]
    rag.full_docs.get_by_id.return_value = {"file_path": f"{KEY}.txt"}
    rag.text_chunks.get_by_ids.return_value = [{"content": "plain text"}]
    rag.chunks_vdb.get_by_ids.return_value = [{"id": "chunk-1"}]
    background: set = set()
    service = DocumentService(tmp_path, background, AdmissionController())
    service._enqueue_file = AsyncMock(return_value=(True, "track-1"))

    accepted = await service.enqueue(rag, metadata(), b"plain text")
    assert accepted.status == "pending"
    assert accepted.documentKey == KEY
    assert list(tmp_path.rglob("*")) != []

    state = await service.status(rag, metadata())
    assert state.status == "processed"
    assert state.failure is None

    deleting = await service.delete(rag, metadata())
    assert deleting.status == "deleting"
    rag.adelete_by_doc_id.assert_awaited_once_with(service.internal_id(KEY, "text/plain"))
    assert (await service.status(rag, metadata())).status == "deleted"


@pytest.mark.asyncio
async def test_parse_timeout_requests_graceful_cancel_and_releases_admission(
    tmp_path: Path,
) -> None:
    release = asyncio.Event()
    rag = AsyncMock()
    rag.workspace = "f" * 64
    rag.apipeline_process_enqueue_documents.side_effect = release.wait
    background: set[asyncio.Task] = set()
    admission = AdmissionController()
    service = DocumentService(
        tmp_path,
        background,
        admission,
        parse_timeout_seconds=0.01,
    )
    service._enqueue_file = AsyncMock(return_value=(True, "track-1"))

    async def cancel(_rag) -> None:
        release.set()

    service._cancel_pipeline = AsyncMock(side_effect=cancel)
    await service.enqueue(rag, metadata(), b"plain text")
    await asyncio.gather(*list(background))
    service._cancel_pipeline.assert_awaited_once_with(rag)
    assert admission.snapshot()["activeIngestions"] == 0
    assert service.processing_failures[(rag.workspace, KEY)] == "PROCESSING_TIMEOUT"
```

- [ ] **Step 2: Run document tests and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_documents.py -q
```

Expected: FAIL because `app.documents` does not exist.

- [ ] **Step 3: Implement bounded inspection and the official file-pipeline bridge**

Create `systems/ai-plane/app/documents.py`:

```python
import asyncio
import hashlib
import io
import shutil
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

import magic
from pypdf import PdfReader

from app.admission import AdmissionController
from app.contracts import (
    DocumentMetadata,
    DocumentMutationResponse,
    DocumentStatusResponse,
    Failure,
)
from lightrag.api.routers.document_routes import pipeline_enqueue_file
from lightrag.kg.shared_storage import get_namespace_data, get_namespace_lock
from lightrag.utils import compute_mdhash_id


class DocumentError(RuntimeError):
    def __init__(self, code: str, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


MEDIA_EXTENSIONS = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/x-markdown": ".md",
    "text/html": ".html",
}
STATUS_MAP = {
    "pending": "pending",
    "preprocessed": "processing",
    "processing": "processing",
    "processed": "processed",
    "failed": "failed",
}


def opaque_filename(document_key: str, media_type: str) -> str:
    try:
        return f"{document_key}{MEDIA_EXTENSIONS[media_type]}"
    except KeyError as error:
        raise DocumentError("UNSUPPORTED_MEDIA_TYPE") from error


def _pdf_image_dimensions(reader: PdfReader):
    for page in reader.pages:
        resources = page.get("/Resources") or {}
        xobjects = resources.get("/XObject") or {}
        xobjects = xobjects.get_object() if hasattr(xobjects, "get_object") else xobjects
        for candidate in xobjects.values():
            obj = candidate.get_object()
            if obj.get("/Subtype") == "/Image":
                yield int(obj.get("/Width", 0)), int(obj.get("/Height", 0))


def inspect_document(
    body: bytes,
    metadata: DocumentMetadata,
    max_bytes: int,
    max_pages: int,
    max_images: int,
    max_pixels: int,
) -> None:
    if not body or len(body) > max_bytes:
        raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
    if hashlib.sha256(body).hexdigest() != metadata.contentChecksum:
        raise DocumentError("INVALID_DOCUMENT")
    if metadata.mediaType not in MEDIA_EXTENSIONS:
        raise DocumentError("UNSUPPORTED_MEDIA_TYPE")
    detected = magic.from_buffer(body[:8192], mime=True).lower()
    allowed_magic = {
        "application/pdf": {"application/pdf"},
        "text/plain": {"text/plain"},
        "text/markdown": {"text/plain"},
        "text/x-markdown": {"text/plain"},
        "text/html": {"text/html", "text/plain"},
    }
    if detected not in allowed_magic[metadata.mediaType]:
        raise DocumentError("INVALID_DOCUMENT")
    if metadata.mediaType == "application/pdf":
        if not body.startswith(b"%PDF-"):
            raise DocumentError("INVALID_DOCUMENT")
        try:
            reader = PdfReader(io.BytesIO(body), strict=True)
            dimensions = list(_pdf_image_dimensions(reader))
        except Exception as error:
            raise DocumentError("INVALID_DOCUMENT") from error
        if len(reader.pages) > max_pages or len(dimensions) > max_images:
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
        if any(width * height > max_pixels for width, height in dimensions):
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
    elif metadata.mediaType.startswith("text/"):
        try:
            body.decode("utf-8", errors="strict")
        except UnicodeDecodeError as error:
            raise DocumentError("INVALID_DOCUMENT") from error


async def purge_stale_uploads(working_dir: Path, older_than_seconds: int) -> None:
    def purge() -> None:
        cutoff = time.time() - older_than_seconds
        for incoming in working_dir.glob("*/incoming"):
            if not incoming.is_dir() or incoming.is_symlink():
                continue
            for candidate in incoming.iterdir():
                if (
                    candidate.is_dir()
                    and not candidate.is_symlink()
                    and candidate.stat(follow_symlinks=False).st_mtime < cutoff
                ):
                    shutil.rmtree(candidate)

    await asyncio.to_thread(purge)


class DocumentService:
    def __init__(
        self,
        working_dir: Path,
        background_tasks: set[asyncio.Task],
        admission: AdmissionController,
        parse_timeout_seconds: float = 600,
        inspection_timeout_seconds: float = 10,
    ) -> None:
        self.working_dir = working_dir
        self.background_tasks = background_tasks
        self.admission = admission
        self.parse_timeout_seconds = parse_timeout_seconds
        self.inspection_timeout_seconds = inspection_timeout_seconds
        self.deleted: set[tuple[str, str]] = set()
        self.processing_failures: dict[tuple[str, str], str] = {}

    @staticmethod
    def internal_id(document_key: str, media_type: str) -> str:
        return compute_mdhash_id(opaque_filename(document_key, media_type), prefix="doc-")

    async def _enqueue_file(self, rag, path: Path):
        return await pipeline_enqueue_file(rag, path)

    async def _cancel_pipeline(self, rag) -> None:
        status = await get_namespace_data("pipeline_status", workspace=rag.workspace)
        lock = get_namespace_lock("pipeline_status", workspace=rag.workspace)
        async with lock:
            if status.get("busy", False):
                status["cancellation_requested"] = True
                status["latest_message"] = "Adapter parse timeout"
                status.setdefault("history_messages", []).append("Adapter parse timeout")

    def _start_processing(
        self,
        rag,
        source_dir: Path,
        admission_lease,
        on_complete: Callable[[], Awaitable[None]] | None,
    ) -> None:
        async def process() -> None:
            identity = (rag.workspace, source_dir.name)
            pipeline = asyncio.create_task(rag.apipeline_process_enqueue_documents())
            try:
                try:
                    await asyncio.wait_for(
                        asyncio.shield(pipeline),
                        timeout=self.parse_timeout_seconds,
                    )
                except TimeoutError:
                    self.processing_failures[identity] = "PROCESSING_TIMEOUT"
                    await self._cancel_pipeline(rag)
                    try:
                        await asyncio.wait_for(pipeline, timeout=30)
                    except TimeoutError:
                        pipeline.cancel()
                        await asyncio.gather(pipeline, return_exceptions=True)
                except Exception:
                    self.processing_failures[identity] = "PROCESSING_FAILED"
            finally:
                if not pipeline.done():
                    pipeline.cancel()
                    await asyncio.gather(pipeline, return_exceptions=True)
                try:
                    await asyncio.to_thread(shutil.rmtree, source_dir, True)
                    await admission_lease.__aexit__(None, None, None)
                finally:
                    if on_complete is not None:
                        await on_complete()

        task = asyncio.create_task(process(), name=f"lightrag-ingest:{source_dir.name}")
        self.background_tasks.add(task)

        def completed(done: asyncio.Task) -> None:
            self.background_tasks.discard(done)
            if not done.cancelled():
                done.exception()

        task.add_done_callback(completed)

    async def enqueue(
        self,
        rag,
        metadata: DocumentMetadata,
        body: bytes,
        *,
        max_bytes: int = 20_971_520,
        max_pages: int = 500,
        max_images: int = 500,
        max_pixels: int = 25_000_000,
        on_complete: Callable[[], Awaitable[None]] | None = None,
    ) -> DocumentMutationResponse:
        try:
            async with asyncio.timeout(self.inspection_timeout_seconds):
                await asyncio.to_thread(
                    inspect_document,
                    body,
                    metadata,
                    max_bytes,
                    max_pages,
                    max_images,
                    max_pixels,
                )
        except TimeoutError as error:
            raise DocumentError("PROCESSING_TIMEOUT", retryable=True) from error
        admission_lease = self.admission.ingestion()
        await admission_lease.__aenter__()
        transferred = False
        try:
            source_dir = self.working_dir / rag.workspace / "incoming" / metadata.documentKey
            await asyncio.to_thread(source_dir.mkdir, parents=True, exist_ok=True)
            source = source_dir / opaque_filename(metadata.documentKey, metadata.mediaType)
            await asyncio.to_thread(source.write_bytes, body)
            accepted, _track_id = await self._enqueue_file(rag, source)
            if not accepted:
                row = await rag.doc_status.get_by_id(
                    self.internal_id(metadata.documentKey, metadata.mediaType)
                )
                if not row:
                    await asyncio.to_thread(shutil.rmtree, source_dir, True)
                    raise DocumentError("PROCESSING_FAILED", retryable=True)
            self.processing_failures.pop((rag.workspace, metadata.documentKey), None)
            self._start_processing(rag, source_dir, admission_lease, on_complete)
            transferred = True
            return DocumentMutationResponse(documentKey=metadata.documentKey, status="pending")
        finally:
            if not transferred:
                await admission_lease.__aexit__(None, None, None)

    async def status(self, rag, metadata: DocumentMetadata) -> DocumentStatusResponse:
        identity = (rag.workspace, metadata.documentKey)
        if identity in self.deleted:
            state = "deleted"
            row = None
        elif identity in self.processing_failures:
            state = "failed"
            row = {"error_msg": self.processing_failures[identity]}
        else:
            row = await rag.doc_status.get_by_id(
                self.internal_id(metadata.documentKey, metadata.mediaType)
            )
            if row is None:
                raise DocumentError("NOT_FOUND")
            raw = str(row.get("status", "")).lower().split(".")[-1]
            state = STATUS_MAP.get(raw, "failed")
        failure = None
        if state == "processed":
            chunk_ids = list(row.get("chunks_list") or [])
            full_doc, text_rows, vector_rows = await asyncio.gather(
                rag.full_docs.get_by_id(
                    self.internal_id(metadata.documentKey, metadata.mediaType)
                ),
                rag.text_chunks.get_by_ids(chunk_ids),
                rag.chunks_vdb.get_by_ids(chunk_ids),
            )
            if (
                not full_doc
                or not chunk_ids
                or len(text_rows) != len(chunk_ids)
                or len(vector_rows) != len(chunk_ids)
            ):
                state = "failed"
        if state == "failed":
            error_text = str((row or {}).get("error_msg", "")).casefold()
            code = "PROCESSING_TIMEOUT" if "timeout" in error_text else "PROCESSING_FAILED"
            failure = Failure(code=code, retryable=True)
        return DocumentStatusResponse(
            documentKey=metadata.documentKey,
            status=state,
            contentChecksum=metadata.contentChecksum,
            pipelineHash=metadata.pipelineHash,
            failure=failure,
        )

    async def delete(self, rag, metadata: DocumentMetadata) -> DocumentMutationResponse:
        identity = (rag.workspace, metadata.documentKey)
        if identity in self.deleted:
            return DocumentMutationResponse(
                documentKey=metadata.documentKey, status="deleted", replayed=True
            )
        await rag.adelete_by_doc_id(self.internal_id(metadata.documentKey, metadata.mediaType))
        self.deleted.add(identity)
        self.processing_failures.pop(identity, None)
        return DocumentMutationResponse(documentKey=metadata.documentKey, status="deleting")
```

The adapter intentionally saves only the opaque key plus the validated extension. At the pinned LightRAG commit, the file pipeline derives `doc-{md5(canonical_basename)}` for a known filename; `internal_id()` reproduces that rule so delete/status never need a raw platform identifier. The processing task owns removal of the temporary upload directory in both success and failure paths.

- [ ] **Step 4: Add a real parser-path integration test**

Create `systems/ai-plane/tests/integration/test_document_pipeline.py`:

```python
import asyncio
import hashlib
import os
from pathlib import Path

import pytest

from app.config import Settings
from app.admission import AdmissionController
from app.contracts import DocumentMetadata
from app.documents import DocumentService
from app.instances import WorkspaceCache
from app.models import create_lightrag

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires the isolated AI-plane Compose profile",
)


@pytest.mark.asyncio
async def test_text_and_pdf_reach_processed_and_delete(tmp_path):
    settings = Settings()
    cache = WorkspaceCache(
        settings.workspace_cache_limit,
        lambda workspace: create_lightrag(workspace, settings),
    )
    service = DocumentService(tmp_path, set(), AdmissionController())
    fixtures = [
        ("text/plain", b"Peraturan layanan berlaku selama tiga puluh hari."),
        (
            "application/pdf",
            (Path(__file__).parents[1] / "fixtures" / "multimodal-policy.pdf").read_bytes(),
        ),
    ]
    for index, (media_type, body) in enumerate(fixtures):
        key = hashlib.sha256(f"doc:{index}".encode()).hexdigest()
        meta = DocumentMetadata(
            documentKey=key,
            filename=f"source-{index}",
            mediaType=media_type,
            contentChecksum=hashlib.sha256(body).hexdigest(),
            pipelineHash=settings.pipeline_hash,
        )
        async with cache.acquire("f" * 64) as rag:
            await service.enqueue(rag, meta, body)
            async with asyncio.timeout(settings.parse_timeout_seconds):
                while (await service.status(rag, meta)).status not in {"processed", "failed"}:
                    await asyncio.sleep(1)
            assert (await service.status(rag, meta)).status == "processed"
            await service.delete(rag, meta)
            assert (await service.status(rag, meta)).status == "deleted"
```

Create `systems/ai-plane/tests/fixtures/build_multimodal_fixture.py`:

```python
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

target = Path(__file__).with_name("multimodal-policy.pdf")
canvas = Canvas(str(target), pagesize=A4)
canvas.drawString(72, 780, "Policy fixture: service limit is 30 days.")
canvas.rect(72, 620, 360, 100)
canvas.line(72, 670, 432, 670)
canvas.line(252, 620, 252, 720)
canvas.drawString(82, 690, "Service")
canvas.drawString(262, 690, "Limit")
canvas.drawString(82, 640, "Example permit")
canvas.drawString(262, 640, "30 days")
canvas.showPage()
canvas.drawString(72, 780, "Diagram: Applicant -> Verifier -> Decision")
canvas.rect(72, 680, 100, 40)
canvas.rect(242, 680, 100, 40)
canvas.rect(412, 680, 100, 40)
canvas.line(172, 700, 242, 700)
canvas.line(342, 700, 412, 700)
canvas.drawString(82, 695, "Applicant")
canvas.drawString(257, 695, "Verifier")
canvas.drawString(427, 695, "Decision")
canvas.drawString(72, 620, "Formula: total = base + surcharge")
canvas.save()
```

Run it once and commit both the deterministic generator and its small redistributable PDF output:

```bash
/tmp/gemastik-ai-plane-plan/bin/python systems/ai-plane/tests/fixtures/build_multimodal_fixture.py
```

- [ ] **Step 5: Run the document unit suite**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_documents.py -q
```

Expected: all tests PASS. The Compose integration test remains explicitly skipped until Task 12 starts the real dependencies.

- [ ] **Step 6: Commit validated document ingestion**

```bash
git add systems/ai-plane/app/documents.py systems/ai-plane/tests/unit/test_documents.py systems/ai-plane/tests/integration/test_document_pipeline.py systems/ai-plane/tests/fixtures/build_multimodal_fixture.py systems/ai-plane/tests/fixtures/multimodal-policy.pdf
git commit -m "feat: add validated LightRAG document ingestion"
```

---

### Task 8: Expose the Hardened Adapter and Grounded Stream

**Files:**
- Create: `systems/ai-plane/app/query.py`
- Create: `systems/ai-plane/app/telemetry.py`
- Create: `systems/ai-plane/app/main.py`
- Create: `systems/ai-plane/tests/unit/test_query.py`
- Create: `systems/ai-plane/tests/contract/test_api.py`
- Create: `systems/ai-plane/tests/security/test_log_redaction.py`
- Create: `systems/ai-plane/tests/helpers.py`

**Interfaces:**
- Consumes: verified request context, a leased workspace instance, `QueryRequest`, and LightRAG `aquery_llm()` structured output.
- Produces: references-first NDJSON, live answer deltas, a terminal `done`, readiness details, redacted logs, and stable safe error codes.

- [ ] **Step 1: Write failing references-first and no-evidence tests**

Create `systems/ai-plane/tests/unit/test_query.py`:

```python
import json
from unittest.mock import AsyncMock

import pytest

from app.contracts import QueryRequest
from app.query import QueryService


async def tokens():
    for token in ["Jawaban ", "aman."]:
        yield token


@pytest.mark.asyncio
async def test_query_is_fixed_mix_reranked_and_references_precede_tokens() -> None:
    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {
            "references": [
                {"reference_id": "1", "file_path": f"{'a' * 64}.pdf"},
            ],
        },
        "llm_response": {"is_streaming": True, "response_iterator": tokens()},
    }
    lines = [json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))]
    assert lines[0] == {
        "version": 1,
        "type": "references",
        "references": [{"referenceId": "1", "documentKey": "a" * 64}],
    }
    assert lines[1]["type"] == "token"
    assert lines[-1] == {"version": 1, "type": "done", "finishReason": "stop"}
    params = rag.aquery_llm.await_args.args[1]
    assert params.mode == "mix"
    assert params.stream is True
    assert params.enable_rerank is True
    assert params.include_references is True


@pytest.mark.asyncio
async def test_empty_or_malformed_references_emit_no_answer_and_no_tokens() -> None:
    for references in [[], [{"reference_id": "1", "file_path": "raw-source-name.pdf"}]]:
        rag = AsyncMock()
        rag.aquery_llm.return_value = {
            "data": {"references": references},
            "llm_response": {"is_streaming": True, "response_iterator": tokens()},
        }
        lines = [
            json.loads(line)
            async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
        ]
        assert lines == [
            {"version": 1, "type": "references", "references": []},
            {"version": 1, "type": "done", "finishReason": "no_evidence"},
        ]
```

- [ ] **Step 2: Run query tests and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/unit/test_query.py -q
```

Expected: FAIL because `app.query` does not exist.

- [ ] **Step 3: Implement the single-synthesis query projection**

Create `systems/ai-plane/app/query.py`:

```python
import asyncio
import json
import re
from collections.abc import AsyncIterator
from pathlib import Path

from app.contracts import (
    DoneEvent,
    QueryRequest,
    Reference,
    ReferenceEvent,
    StreamErrorEvent,
    TokenEvent,
)
from lightrag import QueryParam

OPAQUE_FILE = re.compile(r"^(?P<key>[a-f0-9]{64})\.(pdf|txt|md|html)$")


def ndjson(event) -> str:
    return event.model_dump_json(by_alias=True) + "\n"


def normalize_references(raw: object) -> list[Reference]:
    if not isinstance(raw, list):
        return []
    result: list[Reference] = []
    seen: set[str] = set()
    for position, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            return []
        match = OPAQUE_FILE.fullmatch(Path(str(item.get("file_path", ""))).name)
        if not match:
            return []
        key = match.group("key")
        if key in seen:
            continue
        seen.add(key)
        result.append(Reference(referenceId=str(position), documentKey=key))
    return result[:100]


class QueryService:
    def __init__(self, timeout_seconds: int) -> None:
        self.timeout_seconds = timeout_seconds

    async def stream(self, rag, request: QueryRequest) -> AsyncIterator[str]:
        references_sent = False
        try:
            async with asyncio.timeout(self.timeout_seconds):
                result = await rag.aquery_llm(
                    request.query,
                    QueryParam(
                        mode="mix",
                        stream=True,
                        enable_rerank=True,
                        include_references=True,
                    ),
                )
                if result.get("status") == "failure":
                    yield ndjson(ReferenceEvent(references=[]))
                    yield ndjson(
                        StreamErrorEvent(code="DEPENDENCY_UNAVAILABLE", retryable=True)
                    )
                    return
                references = normalize_references(
                    result.get("data", {}).get("references", [])
                )
                yield ndjson(ReferenceEvent(references=references))
                references_sent = True
                if not references:
                    yield ndjson(DoneEvent(finishReason="no_evidence"))
                    return

                response = result.get("llm_response", {})
                iterator = response.get("response_iterator")
                if response.get("is_streaming") is not True or iterator is None:
                    content = response.get("content")
                    if isinstance(content, str) and content:
                        yield ndjson(TokenEvent(delta=content[:4096]))
                else:
                    async for delta in iterator:
                        if delta:
                            for offset in range(0, len(delta), 4096):
                                yield ndjson(TokenEvent(delta=delta[offset : offset + 4096]))
                yield ndjson(DoneEvent(finishReason="stop"))
        except TimeoutError:
            if not references_sent:
                yield ndjson(ReferenceEvent(references=[]))
            yield ndjson(StreamErrorEvent(code="QUERY_TIMEOUT", retryable=True))
        except Exception:
            if not references_sent:
                yield ndjson(ReferenceEvent(references=[]))
            yield ndjson(StreamErrorEvent(code="INTERNAL_ERROR", retryable=True))
```

The result structure is taken from the pinned `LightRAG.aquery_llm()` implementation: `data.references` is available before `llm_response.response_iterator` is consumed. This is the gate that lets the Platform validate every opaque reference before forwarding the first answer delta without adding a second synthesis call.

- [ ] **Step 4: Write failing route/security/readiness tests**

Create `systems/ai-plane/tests/contract/test_api.py`:

```python
from fastapi.testclient import TestClient

from app.main import create_app
from tests.helpers import signed_headers

pytest_plugins = ["tests.helpers"]


def test_health_is_public_but_every_other_operation_is_signed(test_settings, fake_runtime) -> None:
    app = create_app(test_settings, fake_runtime)
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "alive"}
        assert client.get("/ready").status_code == 401
        assert client.get(f"/v1/workspaces/{'a' * 64}/documents/{'b' * 64}").status_code == 401


def test_query_stream_has_strict_media_type_and_correlation(test_settings, fake_runtime) -> None:
    app = create_app(test_settings, fake_runtime)
    body = b'{"query":"Apa aturannya?"}'
    headers = signed_headers(
        method="POST",
        path=f"/v1/workspaces/{'a' * 64}/query/stream",
        body=body,
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(app) as client:
        response = client.post(
            f"/v1/workspaces/{'a' * 64}/query/stream",
            content=body,
            headers={**headers, "content-type": "application/json"},
        )
    assert response.headers["content-type"].startswith("application/x-ndjson")
    assert response.headers["x-correlation-id"] == headers["x-gemastik-correlation-id"]
```

Create `systems/ai-plane/tests/helpers.py` with a real signer plus a fully in-memory runtime fixture:

```python
import base64
import hashlib
import hmac
import time
import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.admission import AdmissionController
from app.config import Settings
from app.query import QueryService
from app.security import SecurityVerifier


class MemoryLedger:
    def __init__(self):
        self.nonces: set[str] = set()

    async def claim_nonce(self, fingerprint: str, _expires_at: int):
        if fingerprint in self.nonces:
            return False
        self.nonces.add(fingerprint)
        return True


@pytest.fixture
def test_settings(monkeypatch):
    monkeypatch.setenv("AI_PLANE_SERVICE_TOKEN", "s" * 40)
    monkeypatch.setenv(
        "AI_PLANE_SIGNING_SECRET",
        base64.b64encode(bytes([9]) * 32).decode(),
    )
    monkeypatch.setenv("POSTGRES_PASSWORD", "p" * 32)
    return Settings()


def signed_headers(*, method, path, body, workspace, settings):
    timestamp = str(int(time.time()))
    nonce, correlation = str(uuid.uuid4()), str(uuid.uuid4())
    canonical = "\n".join([
        method, path, hashlib.sha256(body).hexdigest(), timestamp, nonce,
        correlation, workspace, "", "1",
    ])
    signature = hmac.new(
        base64.b64decode(
            settings.signing_secret.get_secret_value(),
            validate=True,
        ),
        canonical.encode(),
        hashlib.sha256,
    ).hexdigest()
    return {
        "authorization": f"Bearer {settings.service_token.get_secret_value()}",
        "x-gemastik-timestamp": timestamp,
        "x-gemastik-nonce": nonce,
        "x-gemastik-correlation-id": correlation,
        "x-gemastik-workspace-key": workspace,
        "x-gemastik-signature": f"v1={signature}",
    }


@pytest.fixture
def fake_runtime(test_settings):
    async def token_stream():
        yield "Jawaban aman."

    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {
            "references": [{
                "reference_id": "1",
                "file_path": f"{'b' * 64}.txt",
            }],
        },
        "llm_response": {
            "is_streaming": True,
            "response_iterator": token_stream(),
        },
    }

    class Cache:
        @asynccontextmanager
        async def acquire(self, _workspace):
            yield rag

        def snapshot(self):
            return {"size": 1}

        async def close(self):
            return None

    return SimpleNamespace(
        security=SecurityVerifier(
            MemoryLedger(),
            service_token=test_settings.service_token.get_secret_value(),
            signing_secret=test_settings.signing_secret.get_secret_value(),
        ),
        ledger=AsyncMock(),
        admission=AdmissionController(),
        cache=Cache(),
        documents=AsyncMock(),
        query=QueryService(20),
        metrics=AsyncMock(),
        pool=AsyncMock(),
        http=AsyncMock(),
        background_tasks=set(),
        model_digests={"bge-m3": "test-digest"},
    )
```

Create `systems/ai-plane/tests/security/test_log_redaction.py`:

```python
import logging

from app.telemetry import RedactingFilter


def test_log_filter_removes_secrets_content_and_platform_identifiers() -> None:
    record = logging.LogRecord(
        "adapter",
        logging.ERROR,
        __file__,
        1,
        "Bearer secret NIK=3173 raw policy body institutionId=111",
        (),
        None,
    )
    assert RedactingFilter().filter(record)
    rendered = record.getMessage()
    for forbidden in ["secret", "3173", "raw policy body", "institutionId"]:
        assert forbidden not in rendered
    assert rendered == "[REDACTED]"
```

- [ ] **Step 5: Implement safe telemetry and all approved routes**

Create `systems/ai-plane/app/telemetry.py`:

```python
import logging
import re
from collections import Counter

FORBIDDEN = re.compile(
    r"(?i)(bearer|authorization|nik|citizen|vault|institutionid|agentid|"
    r"sourceid|revisionid|document body|raw policy)"
)


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        rendered = record.getMessage()
        if FORBIDDEN.search(rendered):
            record.msg = "[REDACTED]"
            record.args = ()
        return True


def configure_safe_logging() -> None:
    redactor = RedactingFilter()
    root = logging.getLogger()
    for handler in root.handlers:
        handler.addFilter(redactor)
    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).addFilter(redactor)
    for name in ("lightrag", "ollama", "httpx", "httpcore"):
        logging.getLogger(name).disabled = True


class Metrics:
    def __init__(self) -> None:
        self.counts: Counter[tuple[str, str]] = Counter()

    def increment(self, operation: str, outcome: str) -> None:
        self.counts[(operation, outcome)] += 1

    def snapshot(self) -> dict[str, int]:
        return {
            f"{operation}.{outcome}": value
            for (operation, outcome), value in sorted(self.counts.items())
        }
```

Create `systems/ai-plane/app/main.py` around the previously created `Settings`, `SecurityVerifier`, `WorkspaceCache`, `AdmissionController`, `DocumentService`, and `QueryService`:

```python
import asyncio
import re
import sys
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import asyncpg
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.admission import AdmissionController, AdmissionRejected
from app.config import LIGHTRAG_COMMIT, Settings
from app.contracts import (
    DocumentMetadata,
    DocumentMutationResponse,
    DocumentStatusResponse,
    ErrorResponse,
    QueryRequest,
)
from app.documents import DocumentError, DocumentService, purge_stale_uploads
from app.instances import WorkspaceCache
from app.models import create_lightrag
from app.query import QueryService
from app.security import PostgresSecurityLedger, SecurityError, SecurityVerifier
from app.telemetry import Metrics, configure_safe_logging


def error_response(code: str, retryable: bool, correlation_id: UUID, status: int):
    return JSONResponse(
        ErrorResponse(
            code=code, retryable=retryable, correlationId=correlation_id
        ).model_dump(mode="json"),
        status_code=status,
    )


async def bounded_body(request: Request, maximum: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > maximum:
                raise SecurityError("PAYLOAD_TOO_LARGE", 413)
        except ValueError as error:
            raise SecurityError("INVALID_REQUEST", 400) from error
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > maximum:
            raise SecurityError("PAYLOAD_TOO_LARGE", 413)
    raw = bytes(body)
    request._body = raw  # Starlette replays this exact verified body to form/JSON parsers.
    return raw


def create_app(settings: Settings | None = None, runtime=None) -> FastAPI:
    settings = settings or Settings()
    configure_safe_logging()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if runtime is not None:
            for name, value in vars(runtime).items():
                setattr(app.state, name, value)
            yield
            return
        app.state.pool = await asyncpg.create_pool(
            host=settings.postgres_host,
            port=settings.postgres_port,
            user=settings.postgres_user,
            password=settings.postgres_password.get_secret_value(),
            database=settings.postgres_database,
            min_size=2,
            max_size=settings.postgres_max_connections,
        )
        app.state.http = httpx.AsyncClient(timeout=2.0)
        model_response = await app.state.http.get(
            str(settings.ollama_url).rstrip("/") + "/api/tags"
        )
        model_response.raise_for_status()
        available_model_digests = {
            item["name"]: item["digest"] for item in model_response.json()["models"]
        }
        app.state.model_digests = {}
        for required in ("gemma4:31b", "qwen3:8b", "bge-m3"):
            resolved = required if ":" in required else f"{required}:latest"
            digest = available_model_digests.get(required) or available_model_digests.get(resolved)
            if digest is None:
                raise RuntimeError("REQUIRED_MODEL_UNAVAILABLE")
            app.state.model_digests[required] = digest
        app.state.background_tasks = set()
        app.state.ledger = PostgresSecurityLedger(app.state.pool)
        app.state.security = SecurityVerifier(
            app.state.ledger,
            service_token=settings.service_token.get_secret_value(),
            signing_secret=settings.signing_secret.get_secret_value(),
        )
        app.state.admission = AdmissionController()
        app.state.cache = WorkspaceCache(
            settings.workspace_cache_limit,
            lambda workspace: create_lightrag(workspace, settings),
        )
        app.state.documents = DocumentService(
            settings.working_dir,
            app.state.background_tasks,
            app.state.admission,
            parse_timeout_seconds=settings.parse_timeout_seconds,
        )
        app.state.query = QueryService(settings.query_timeout_seconds)
        app.state.metrics = Metrics()
        await purge_stale_uploads(settings.working_dir, settings.parse_timeout_seconds)
        yield
        tasks = list(app.state.background_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await app.state.cache.close()
        await app.state.http.aclose()
        await app.state.pool.close()

    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def verify(request: Request, call_next):
        if request.url.path == "/health":
            return await call_next(request)
        correlation_text = request.headers.get("x-gemastik-correlation-id", "")
        try:
            correlation = UUID(correlation_text)
        except ValueError:
            correlation = uuid4()
        try:
            raw_body = await bounded_body(request, settings.max_file_bytes + 65_536)
            match = re.fullmatch(
                r"/v1/workspaces/(?P<workspace>[a-f0-9]{64})(?:/.*)?",
                request.url.path,
            )
            workspace = match.group("workspace") if match else ""
            context = await request.app.state.security.verify(
                method=request.method,
                path=request.url.path,
                workspace=workspace,
                body=raw_body,
                headers={key.lower(): value for key, value in request.headers.items()},
                mutation=request.method in {"POST", "DELETE"}
                and "/documents" in request.url.path,
            )
            request.state.security = context
            response = await call_next(request)
        except SecurityError as error:
            response = error_response(
                error.code,
                error.status_code >= 500 or error.code == "OVERLOADED",
                correlation,
                error.status_code,
            )
        except Exception:
            request.app.state.metrics.increment("request", "internal_error")
            response = error_response(
                "INTERNAL_ERROR",
                True,
                correlation,
                503,
            )
        response.headers["x-correlation-id"] = str(correlation)
        return response

    @app.exception_handler(DocumentError)
    async def document_error(request: Request, error: DocumentError):
        status = {
            "NOT_FOUND": 404,
            "DOCUMENT_LIMIT_EXCEEDED": 413,
            "UNSUPPORTED_MEDIA_TYPE": 415,
            "PROCESSING_TIMEOUT": 503,
        }.get(error.code, 400)
        return error_response(
            error.code,
            error.retryable,
            UUID(request.state.security.correlation_id),
            status,
        )

    @app.exception_handler(AdmissionRejected)
    async def admission_error(request: Request, error: AdmissionRejected):
        response = error_response(
            error.code,
            True,
            UUID(request.state.security.correlation_id),
            429,
        )
        response.headers["Retry-After"] = str(error.retry_after)
        return response

    @app.get("/health")
    async def health():
        return {"status": "alive"}

    @app.get("/ready")
    async def ready(request: Request):
        async def probe(url: str) -> None:
            response = await request.app.state.http.get(url)
            response.raise_for_status()

        probes = {
            "postgres": request.app.state.pool.fetchval("select 1"),
            "ollama": probe(
                str(settings.ollama_url).rstrip("/") + "/api/tags"
            ),
            "mineru": probe(
                str(settings.mineru_url).rstrip("/") + "/health"
            ),
            "reranker": probe(
                str(settings.rerank_url).split("/v1/rerank", 1)[0] + "/health"
            ),
        }
        outcomes = await asyncio.gather(*probes.values(), return_exceptions=True)
        dependencies = {
            name: "healthy" if not isinstance(outcome, Exception) else "unhealthy"
            for name, outcome in zip(probes, outcomes, strict=True)
        }
        ready_state = all(value == "healthy" for value in dependencies.values())
        snapshot = request.app.state.cache.snapshot()
        return JSONResponse({
            "status": "ready" if ready_state else "not_ready",
            "apiVersion": "1",
            "lightragCommit": LIGHTRAG_COMMIT,
            "schemaVersion": settings.schema_version,
            "pipelineHash": settings.pipeline_hash,
            "workspace": {
                "algorithm": "hmac-sha256-v1",
                "cacheLimit": settings.workspace_cache_limit,
                "cacheSize": snapshot["size"],
            },
            "storage": {
                "kv": "PGKVStorage",
                "vector": "PGVectorStorage",
                "graph": "PGGraphStorage",
                "documentStatus": "PGDocStatusStorage",
            },
            "models": {
                "extract": settings.extract_model,
                "query": settings.query_model,
                "keyword": settings.keyword_model,
                "vlm": settings.vlm_model,
                "reranker": settings.reranker_model,
            },
            "embedding": {
                "model": settings.embedding_model,
                "dimensions": 1024,
                "prefixPolicy": "none",
                "fingerprint": settings.embedding_fingerprint(
                    request.app.state.model_digests["bge-m3"]
                ),
            },
            "dependencies": dependencies,
            "queue": request.app.state.admission.snapshot(),
        }, status_code=200 if ready_state else 503)

    @app.post("/v1/workspaces/{workspace_key}/documents", status_code=202)
    async def create_document(workspace_key: str, request: Request):
        if not request.headers.get("content-type", "").startswith("multipart/form-data;"):
            raise DocumentError("INVALID_DOCUMENT")
        form = await request.form()
        if set(form.keys()) != {"metadata", "file"}:
            raise DocumentError("INVALID_DOCUMENT")
        metadata_value = form["metadata"]
        upload = form["file"]
        if not isinstance(metadata_value, str) or not isinstance(upload, UploadFile):
            raise DocumentError("INVALID_DOCUMENT")
        try:
            metadata = DocumentMetadata.model_validate_json(metadata_value)
        except ValidationError as error:
            raise DocumentError("INVALID_DOCUMENT") from error
        body = await upload.read()
        if metadata.pipelineHash != settings.pipeline_hash:
            raise DocumentError("INVALID_DOCUMENT")
        cache_lease = request.app.state.cache.acquire(workspace_key)
        rag = await cache_lease.__aenter__()
        lease_transferred = False

        async def release_cache() -> None:
            await cache_lease.__aexit__(None, None, None)

        try:
            async def operation():
                nonlocal lease_transferred
                await register_document(
                    request.app.state.pool, workspace_key, metadata
                )
                result = await request.app.state.documents.enqueue(
                    rag,
                    metadata,
                    body,
                    on_complete=release_cache,
                )
                lease_transferred = True
                return result

            result = await run_idempotent(
                request.app.state.ledger,
                request.state.security,
                operation,
            )
        finally:
            if not lease_transferred:
                await cache_lease.__aexit__(None, None, None)
        return result.model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/documents/{document_key}")
    async def get_document(workspace_key: str, document_key: str, request: Request):
        metadata, deleted = await document_metadata(
            request.app.state.pool,
            workspace_key, document_key
        )
        if deleted:
            return DocumentStatusResponse(
                documentKey=document_key,
                status="deleted",
                contentChecksum=metadata.contentChecksum,
                pipelineHash=metadata.pipelineHash,
                failure=None,
            ).model_dump(mode="json")
        async with request.app.state.cache.acquire(workspace_key) as rag:
            result = await request.app.state.documents.status(rag, metadata)
        return result.model_dump(mode="json")

    @app.delete("/v1/workspaces/{workspace_key}/documents/{document_key}", status_code=202)
    async def delete_document(workspace_key: str, document_key: str, request: Request):
        metadata, deleted = await document_metadata(
            request.app.state.pool,
            workspace_key, document_key
        )
        if deleted:
            return DocumentMutationResponse(
                documentKey=document_key, status="deleted", replayed=True
            ).model_dump(mode="json")
        async with request.app.state.admission.ingestion():
            async with request.app.state.cache.acquire(workspace_key) as rag:
                async def operation():
                    result = await request.app.state.documents.delete(rag, metadata)
                    await request.app.state.pool.execute(
                        """
                        update gemastik_documents set deleted_at = now()
                        where workspace_key = $1 and document_key = $2
                        """,
                        workspace_key,
                        document_key,
                    )
                    return result

                result = await run_idempotent(
                    request.app.state.ledger,
                    request.state.security,
                    operation,
                )
        return result.model_dump(mode="json")

    @app.post("/v1/workspaces/{workspace_key}/query/stream")
    async def query_stream(workspace_key: str, request: Request):
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            query = QueryRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        admission = request.app.state.admission.query()
        lease = request.app.state.cache.acquire(workspace_key)
        await admission.__aenter__()
        try:
            rag = await lease.__aenter__()
        except BaseException:
            await admission.__aexit__(*sys.exc_info())
            raise

        async def body():
            try:
                async for line in request.app.state.query.stream(rag, query):
                    yield line
            finally:
                await lease.__aexit__(None, None, None)
                await admission.__aexit__(None, None, None)

        return StreamingResponse(body(), media_type="application/x-ndjson")

    return app
```

Add these helpers in `main.py`; they compose the Task 5 ledger without creating a second security path:

```python
async def register_document(
    pool: asyncpg.Pool,
    workspace_key: str,
    metadata: DocumentMetadata,
) -> None:
    await pool.execute(
        """
        insert into gemastik_documents (
          workspace_key, document_key, media_type, content_checksum, pipeline_hash
        ) values ($1, $2, $3, $4, $5)
        on conflict (workspace_key, document_key) do nothing
        """,
        workspace_key,
        metadata.documentKey,
        metadata.mediaType,
        metadata.contentChecksum,
        metadata.pipelineHash,
    )
    existing, _deleted = await document_metadata(pool, workspace_key, metadata.documentKey)
    if (
        existing.documentKey,
        existing.mediaType,
        existing.contentChecksum,
        existing.pipelineHash,
    ) != (
        metadata.documentKey,
        metadata.mediaType,
        metadata.contentChecksum,
        metadata.pipelineHash,
    ):
        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)


async def document_metadata(
    pool: asyncpg.Pool,
    workspace_key: str,
    document_key: str,
) -> tuple[DocumentMetadata, bool]:
    row = await pool.fetchrow(
        """
        select document_key, media_type, content_checksum, pipeline_hash, deleted_at
        from gemastik_documents
        where workspace_key = $1 and document_key = $2
        """,
        workspace_key,
        document_key,
    )
    if row is None:
        raise SecurityError("NOT_FOUND", 404)
    return (
        DocumentMetadata(
            documentKey=row["document_key"],
            filename="opaque",
            mediaType=row["media_type"],
            contentChecksum=row["content_checksum"],
            pipelineHash=row["pipeline_hash"],
        ),
        row["deleted_at"] is not None,
    )


async def run_idempotent(ledger, verified, operation):
    if not verified.idempotency_key:
        raise SecurityError("INVALID_REQUEST", 400)
    state, status_code, response = await ledger.begin_mutation(
        verified.idempotency_key,
        verified.request_hash,
    )
    if state == "completed":
        replay = DocumentMutationResponse.model_validate(response)
        return replay.model_copy(update={"replayed": True})
    if state == "running":
        raise SecurityError("OVERLOADED", 409)
    result = await operation()
    payload = result.model_dump(mode="json")
    await ledger.finish_mutation(
        verified.idempotency_key,
        verified.request_hash,
        202,
        payload,
    )
    return result
```

Add this exact opaque table to `001_ai_plane_control.sql`:

```sql
create table if not exists gemastik_documents (
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  media_type text not null check (
    media_type in (
      'application/pdf', 'text/plain', 'text/markdown', 'text/x-markdown', 'text/html'
    )
  ),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_key, document_key)
);
revoke all on gemastik_documents from public;
```

The mutation result ledger and document row are in the same PostgreSQL trust boundary. Insert the row before enqueue, compare every immutable field on replay, and set `deleted_at` only after `adelete_by_doc_id()` succeeds. Startup removes any `incoming/` directory older than the parse timeout before accepting traffic, covering crash leftovers without touching LightRAG storage.

- [ ] **Step 6: Run the adapter contract, security, and query tests**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest \
  systems/ai-plane/tests/unit/test_query.py \
  systems/ai-plane/tests/contract/test_api.py \
  systems/ai-plane/tests/security/test_log_redaction.py -q
```

Expected: all tests PASS. Also run:

```bash
rg -n -i 'nik|citizen|vault|institution_id|agent_id|source_id|revision_id' systems/ai-plane/app
```

Expected: no matches except the deny-list terms in `telemetry.py`; no Platform UUID field is accepted by an adapter contract.

- [ ] **Step 7: Commit the adapter boundary**

```bash
git add systems/ai-plane/app/query.py systems/ai-plane/app/telemetry.py systems/ai-plane/app/main.py systems/ai-plane/app/security.py systems/ai-plane/migrations/001_ai_plane_control.sql systems/ai-plane/tests
git commit -m "feat: expose hardened LightRAG adapter"
```

---

### Task 9: Build the Strict Platform Client and Citation Gate

**Files:**
- Create: `systems/platform/web/lib/lightrag/client.ts`
- Create: `systems/platform/web/lib/lightrag/citations.ts`
- Create: `systems/platform/web/tests/unit/lightrag-client.test.ts`
- Create: `systems/platform/web/tests/unit/lightrag-citations.test.ts`

**Interfaces:**
- Consumes: the Task 1 Zod contracts, Task 3 canonical signer, opaque keys, exact file bytes, and service-role Supabase access.
- Produces: bounded adapter calls, validated NDJSON events, and user-safe citation metadata only after every reference passes the institution/agent/serving-state join.

- [ ] **Step 1: Write failing client and citation tests**

Create `systems/platform/web/tests/unit/lightrag-client.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { LightRagClient } from "@/lib/lightrag/client";

const testConfig = () => ({
  baseUrl: "http://ai-plane-tunnel:19621",
  token: "s".repeat(40),
  signingSecret: Buffer.alloc(32, 9).toString("base64"),
  timeoutMs: 20_000,
});
const collect = async <T>(events: AsyncIterable<T>) => {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
};

describe("LightRagClient", () => {
  it("rejects a token before references and a line larger than the contract bound", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(
        '{"version":1,"type":"token","delta":"bad"}\n',
        { headers: { "content-type": "application/x-ndjson" } },
      ))
      .mockResolvedValueOnce(new Response(
        `${"x".repeat(65_537)}\n`,
        { headers: { "content-type": "application/x-ndjson" } },
      ));
    const client = new LightRagClient(testConfig(), fetch);
    await expect(collect(client.queryStream("a".repeat(64), "Apa?")))
      .rejects.toThrow("INVALID_STREAM_ORDER");
    await expect(collect(client.queryStream("a".repeat(64), "Apa?")))
      .rejects.toThrow("STREAM_LINE_TOO_LARGE");
  });

  it("uses deterministic multipart bytes and signs the exact transmitted body", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      apiVersion: "1", documentKey: "b".repeat(64), status: "pending", replayed: false,
    }), { status: 202, headers: { "content-type": "application/json" } }));
    const client = new LightRagClient(testConfig(), fetch);
    await client.uploadDocument("a".repeat(64), {
      documentKey: "b".repeat(64),
      filename: "ignored.pdf",
      mediaType: "application/pdf",
      contentChecksum: "c".repeat(64),
      pipelineHash: "d".repeat(64),
    }, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    const [, init] = fetch.mock.calls[0];
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(init.headers["X-Gemastik-Signature"]).toMatch(/^v1=[a-f0-9]{64}$/);
  });
});
```

Create `systems/platform/web/tests/unit/lightrag-citations.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { projectCitations } from "@/lib/lightrag/citations";

function fakeCitationDb(rows: unknown[]) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return { from: () => chain } as never;
}

const citationRows = (states: string[]) => states.map((state, index) => ({
  document_key: String.fromCharCode(97 + index).repeat(64),
  institution_id: "institution-1",
  agent_id: "agent-1",
  state,
  source: {
    id: `source-${index + 1}`,
    title: `Policy ${index + 1}`,
    kind: "url",
    source_url: `https://example.invalid/policy-${index + 1}`,
    storage_path: null,
    serving_state: "serving",
  },
  revision: {
    id: `revision-${index + 1}`,
    serving_state: state === "serving" ? "serving" : "not_serving",
  },
}));

const citationInput = () => ({
  institutionId: "institution-1",
  agentId: "agent-1",
  references: [
    { referenceId: "1", documentKey: "a".repeat(64) },
    { referenceId: "2", documentKey: "b".repeat(64) },
  ],
});

describe("projectCitations", () => {
  it("rejects the complete answer if any opaque reference is missing or cross-scoped", async () => {
    const db = fakeCitationDb([
      {
        document_key: "a".repeat(64),
        institution_id: "institution-1",
        agent_id: "agent-1",
        state: "serving",
        source: {
          id: "source-1", title: "Policy", kind: "url",
          source_url: "https://example.invalid/policy", storage_path: null,
          serving_state: "serving",
        },
        revision: { id: "revision-1", serving_state: "serving" },
      },
    ]);
    await expect(projectCitations(db, {
      institutionId: "institution-1",
      agentId: "agent-1",
      references: [
        { referenceId: "1", documentKey: "a".repeat(64) },
        { referenceId: "2", documentKey: "b".repeat(64) },
      ],
    })).rejects.toMatchObject({ code: "REFERENCE_SCOPE_MISMATCH" });
  });

  it("accepts serving and pending-delete mappings without exposing opaque keys", async () => {
    const db = fakeCitationDb(citationRows(["serving", "deleting"]));
    const citations = await projectCitations(db, citationInput());
    expect(citations).toHaveLength(2);
    expect(JSON.stringify(citations)).not.toContain("documentKey");
    expect(citations[0]).toMatchObject({ sourceId: "source-1", title: "Policy 1" });
  });
});
```

- [ ] **Step 2: Run the Platform tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-client.test.ts tests/unit/lightrag-citations.test.ts
```

Expected: FAIL because the client and citation gate do not exist.

- [ ] **Step 3: Implement exact-body HTTP and a strict NDJSON state machine**

Create `systems/platform/web/lib/lightrag/client.ts`:

```ts
import "server-only";
import { randomUUID } from "node:crypto";
import {
  adapterErrorResponseSchema,
  adapterStreamEventSchema,
  documentMutationResponseSchema,
  documentStatusResponseSchema,
  queryRequestSchema,
  readinessSchema,
  type DocumentMetadata,
  type AdapterStreamEvent,
} from "./contracts";
import { signAdapterRequest } from "./signature";

type ClientConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs: number;
};

const encoder = new TextEncoder();

function multipart(metadata: DocumentMetadata, file: Uint8Array) {
  const boundary = `gemastik-${metadata.documentKey}`;
  const head = encoder.encode(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="metadata"\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${metadata.documentKey}"\r\n` +
    `Content-Type: ${metadata.mediaType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.length + tail.length);
  body.set(head, 0);
  body.set(file, head.length);
  body.set(tail, head.length + file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export class LightRagClient {
  constructor(
    private readonly config: ClientConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async request(
    method: string,
    path: string,
    workspaceKey: string,
    body: Uint8Array,
    contentType?: string,
    idempotencyKey?: string,
    externalSignal?: AbortSignal,
  ) {
    const correlationId = randomUUID();
    const headers = signAdapterRequest({
      method, path, workspaceKey, body, correlationId,
      nonce: randomUUID(), timestamp: Math.floor(Date.now() / 1000).toString(),
      idempotencyKey: idempotencyKey ?? "",
      serviceToken: this.config.token,
      signingSecret: this.config.signingSecret,
    });
    const response = await this.fetcher(`${this.config.baseUrl}${path}`, {
      method,
      headers: {
        ...headers,
        ...(contentType ? { "content-type": contentType } : {}),
      },
      body: body.length ? body : undefined,
      signal: externalSignal
        ? AbortSignal.any([externalSignal, AbortSignal.timeout(this.config.timeoutMs)])
        : AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw await adapterError(response);
    return response;
  }

  async uploadDocument(
    workspaceKey: string,
    metadata: DocumentMetadata,
    file: Uint8Array,
    idempotencyKey = randomUUID(),
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/documents`;
    const encoded = multipart(metadata, file);
    const response = await this.request(
      "POST", path, workspaceKey, encoded.body, encoded.contentType, idempotencyKey, signal,
    );
    return documentMutationResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async getDocument(workspaceKey: string, documentKey: string, signal?: AbortSignal) {
    const path = `/v1/workspaces/${workspaceKey}/documents/${documentKey}`;
    const response = await this.request(
      "GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    return documentStatusResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async deleteDocument(
    workspaceKey: string,
    documentKey: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/documents/${documentKey}`;
    const response = await this.request(
      "DELETE", path, workspaceKey, new Uint8Array(), undefined, idempotencyKey, signal,
    );
    return documentMutationResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async getReadiness(workspaceKey: string, signal?: AbortSignal) {
    const response = await this.request(
      "GET", "/ready", workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    return readinessSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async *queryStream(
    workspaceKey: string,
    query: string,
    signal?: AbortSignal,
  ): AsyncGenerator<AdapterStreamEvent> {
    const path = `/v1/workspaces/${workspaceKey}/query/stream`;
    const body = encoder.encode(JSON.stringify(queryRequestSchema.parse({ query })));
    const response = await this.request(
      "POST", path, workspaceKey, body, "application/json", undefined, signal,
    );
    if (!response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
      throw Object.assign(new Error("INVALID_CONTENT_TYPE"), { code: "INVALID_CONTENT_TYPE" });
    }
    if (!response.body) throw new Error("EMPTY_STREAM");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    let phase: "references" | "tokens" | "done" = "references";
    let completed = false;
    try {
      for (;;) {
        const { value = "", done } = await reader.read();
        pending += value;
        if (pending.length > 65_536 && !pending.includes("\n")) {
          throw new Error("STREAM_LINE_TOO_LARGE");
        }
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          if (line.length > 65_536) throw new Error("STREAM_LINE_TOO_LARGE");
          const event = adapterStreamEventSchema.parse(JSON.parse(line));
          if (event.type === "references") {
            if (phase !== "references") throw new Error("INVALID_STREAM_ORDER");
            phase = "tokens";
          } else if (event.type === "done" || event.type === "error") {
            if (phase !== "tokens") throw new Error("INVALID_STREAM_ORDER");
            phase = "done";
          } else if (phase !== "tokens") {
            throw new Error("INVALID_STREAM_ORDER");
          }
          yield event;
        }
        if (done) break;
      }
      if (pending || phase !== "done") throw new Error("TRUNCATED_STREAM");
      completed = true;
    } finally {
      if (!completed) await reader.cancel().catch(() => undefined);
    }
  }
}

async function readBoundedText(response: Response, maximum: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new Error("ADAPTER_ERROR_BODY_TOO_LARGE");
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function adapterError(response: Response) {
  const parsedRetryAfter = Number.parseInt(response.headers.get("retry-after") ?? "0", 10);
  const retryAfter = Number.isFinite(parsedRetryAfter)
    ? Math.min(60, Math.max(0, parsedRetryAfter))
    : 0;
  let parsed;
  try {
    const body = await readBoundedText(response, 65_536);
    parsed = adapterErrorResponseSchema.parse(JSON.parse(body));
  } catch {
    return Object.assign(new Error("ADAPTER_REQUEST_FAILED"), {
      code: "ADAPTER_REQUEST_FAILED",
      retryable: response.status === 429 || response.status === 503,
      retryAfter,
    });
  }
  return Object.assign(new Error(parsed.code), {
    code: parsed.code,
    retryable: parsed.retryable,
    retryAfter,
    correlationId: parsed.correlationId,
  });
}
```

The unknown response path discards response text rather than interpolating it into logs. The known path exposes only contract code, retry class, bounded `Retry-After`, and correlation ID.

- [ ] **Step 4: Implement the all-or-nothing citation projection**

Create `systems/platform/web/lib/lightrag/citations.ts`:

```ts
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { Reference } from "./contracts";

type CitationInput = {
  institutionId: string;
  agentId: string;
  references: Reference[];
};

export async function projectCitations(
  supabase: SupabaseClient<Database>,
  input: CitationInput,
) {
  const keys = [...new Set(input.references.map((reference) => reference.documentKey))];
  const { data, error } = await supabase
    .from("lightrag_document_mappings")
    .select(`
      document_key,institution_id,agent_id,state,
      source:knowledge_sources!inner(id,title,kind,source_url,storage_path,serving_state),
      revision:knowledge_source_revisions!inner(id,serving_state)
    `)
    .eq("institution_id", input.institutionId)
    .eq("agent_id", input.agentId)
    .in("document_key", keys)
    .in("state", ["serving", "deleting"]);
  if (error) throw error;
  const byKey = new Map((data ?? []).map((row) => [row.document_key, row]));
  if (byKey.size !== keys.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }
  return input.references.map((reference) => {
    const row = byKey.get(reference.documentKey)!;
    if (
      row.institution_id !== input.institutionId ||
      row.agent_id !== input.agentId ||
      !["serving", "pending_deactivation"].includes(row.source.serving_state) ||
      (
        row.state === "serving" &&
        row.revision.serving_state !== "serving"
      ) ||
      (
        row.state === "deleting" &&
        !["serving", "not_serving", "deactivated"].includes(
          row.revision.serving_state,
        )
      )
    ) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    return {
      sourceId: row.source.id,
      title: row.source.title,
      location: row.source.kind === "url"
        ? { type: "url", url: row.source.source_url }
        : { type: "file" },
    };
  });
}
```

On `REFERENCE_SCOPE_MISMATCH`, record only correlation ID, a separately computed SHA-256 workspace fingerprint prefix, missing-reference count, and operation. Cancel the adapter reader before forwarding a token, return the existing safe grounded-no-answer message, and never log or display an opaque key or a prefix of one.

- [ ] **Step 5: Run client and citation tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-client.test.ts tests/unit/lightrag-citations.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all tests PASS and TypeScript reports no errors.

- [ ] **Step 6: Commit the Platform boundary**

```bash
git add systems/platform/web/lib/lightrag/client.ts systems/platform/web/lib/lightrag/citations.ts systems/platform/web/tests/unit/lightrag-client.test.ts systems/platform/web/tests/unit/lightrag-citations.test.ts
git commit -m "feat: add strict LightRAG platform client"
```

---

### Task 10: Replace Worker Ingestion with Availability-First LightRAG Lifecycle

**Files:**
- Create: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Create: `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/lib/knowledge/retry.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/lib/knowledge/url-policy.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-worker.test.ts`
- Modify: `systems/platform/web/tests/unit/url-policy.test.ts`

**Interfaces:**
- Consumes: a claimed `index_revision` or `delete_document` job, SSRF-safe platform-fetched bytes, active agent scopes, derived opaque keys, and the adapter lifecycle.
- Produces: one independently validated mapping per institution/agent/revision, an atomic serving switch only after all target mappings are processed, and retry-until-confirmed deletes before deactivation.

- [ ] **Step 1: Write failing multi-scope and revised-document lifecycle tests**

Create `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`:

```ts
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { LightRagClient } from "@/lib/lightrag/client";
import {
  indexRevisionForScopes,
  deleteMappedDocument,
} from "@/lib/lightrag/lifecycle";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  agent1: "00000000-0000-4000-8000-000000000002",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  agent2: "00000000-0000-4000-8000-000000000005",
  job: "00000000-0000-4000-8000-000000000010",
  mapping: "00000000-0000-4000-8000-000000000011",
};

function lifecycleDb(hooks: {
  insert?: (agentId: string) => void;
  activate?: () => void;
} = {}) {
  let mapping: Record<string, unknown> = {};
  const activate = vi.fn(async () => {
    hooks.activate?.();
    return { error: null };
  });
  const completeDelete = vi.fn(async () => ({ error: null }));
  const value = {
    activate,
    completeDelete,
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        mapping = { id: IDS.mapping, ...row };
        hooks.insert?.(row.agent_id as string);
        return { error: null };
      },
      select: () => {
        const chain = {
          eq: () => chain,
          single: async () => ({ data: mapping, error: null }),
        };
        return chain;
      },
      update: () => {
        const chain = {
          eq: () => chain,
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ error: null }).then(resolve),
        };
        return chain;
      },
    }),
    rpc: (name: string) =>
      name === "activate_lightrag_revision" ? activate() : completeDelete(),
  };
  return value as unknown as SupabaseClient<Database> & {
    activate: typeof activate;
    completeDelete: typeof completeDelete;
  };
}

function lifecycleClient(trace: string[], agent: string, states: string[]) {
  let position = 0;
  return {
    getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
    uploadDocument: vi.fn(async () => {
      trace.push(`upload:${agent}`);
      return { status: "pending" };
    }),
    getDocument: vi.fn(async () => ({
      status: states[Math.min(position++, states.length - 1)],
      failure: states[position - 1] === "failed"
        ? { code: "PROCESSING_FAILED", retryable: true }
        : null,
    })),
    deleteDocument: vi.fn(async () => ({ status: "deleting" })),
  } as unknown as LightRagClient;
}

function baseIndexInput(db = lifecycleDb(), client = lifecycleClient([], "agent", ["processed"])) {
  return {
    db,
    clientForAgent: () => client,
    workspaceSecret: Buffer.alloc(32, 7).toString("base64"),
    institutionId: IDS.institution,
    sourceId: IDS.source,
    revisionId: IDS.revision,
    jobId: IDS.job,
    workerId: "worker-1",
    mediaType: "text/plain" as const,
    bytes: new TextEncoder().encode("policy"),
    agentIds: [IDS.agent1],
    signal: AbortSignal.timeout(5_000),
  };
}

const mappedDocument = () => ({
  id: IDS.mapping,
  institution_id: IDS.institution,
  workspace_key: "a".repeat(64),
  document_key: "b".repeat(64),
  content_checksum: "c".repeat(64),
  pipeline_hash: "d".repeat(64),
});

describe("LightRAG lifecycle", () => {
  it("inserts mappings before upload and activates only after every scope is processed", async () => {
    const trace: string[] = [];
    const db = lifecycleDb({
      insert: (agentId) => trace.push(`mapping:${agentId}`),
      activate: () => trace.push("activate"),
    });
    const clients = new Map([
      [IDS.agent1, lifecycleClient(trace, "agent-1", ["pending", "processed"])],
      [IDS.agent2, lifecycleClient(trace, "agent-2", ["processing", "processed"])],
    ]);
    const bytes = new TextEncoder().encode("policy");
    const result = await indexRevisionForScopes({
      db,
      clientForAgent: (agentId) => clients.get(agentId)!,
      workspaceSecret: Buffer.alloc(32, 7).toString("base64"),
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      jobId: IDS.job,
      workerId: "worker-1",
      mediaType: "text/plain",
      bytes,
      agentIds: [IDS.agent1, IDS.agent2],
      signal: AbortSignal.timeout(5_000),
    });
    expect(result).toHaveLength(2);
    expect(trace.at(-1)).toBe("activate");
    expect(result.every((mapping) => mapping.contentChecksum === createHash("sha256").update(bytes).digest("hex"))).toBe(true);
  });

  it("does not switch the old revision when one new scope fails", async () => {
    const db = lifecycleDb();
    const client = lifecycleClient([], "agent", ["failed"]);
    await expect(indexRevisionForScopes(baseIndexInput(db, client)))
      .rejects.toMatchObject({ code: "PROCESSING_FAILED" });
    expect(db.activate).not.toHaveBeenCalled();
  });

  it("completes source deletion only after adapter deletion is observed", async () => {
    const db = lifecycleDb();
    const client = lifecycleClient([], "agent", ["deleting", "deleted"]);
    await deleteMappedDocument({
      db,
      client,
      jobId: "00000000-0000-4000-8000-000000000010",
      workerId: "worker-1",
      mapping: mappedDocument(),
      signal: AbortSignal.timeout(5_000),
    });
    expect(db.completeDelete).toHaveBeenCalledOnce();
  });
});
```

The test helper uses only in-memory fakes: it records mapping inserts, adapter calls, polling states, activation RPCs, and delete completion. Give every fake identifier a valid UUID and every opaque key 64 lowercase hex characters so the same Zod types are exercised as production.

- [ ] **Step 2: Run lifecycle tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-lifecycle.test.ts
```

Expected: FAIL because `lib/lightrag/lifecycle.ts` does not exist.

- [ ] **Step 3: Implement per-scope mapping, polling, and activation**

Create `systems/platform/web/lib/lightrag/lifecycle.ts`:

```ts
import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { deriveDocumentKey, deriveWorkspaceKey } from "./keys";
import type { LightRagClient } from "./client";

const POLL_MS = 1_000;

function pause(signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, POLL_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function indexRevisionForScopes(input: {
  db: SupabaseClient<Database>;
  clientForAgent(agentId: string): LightRagClient;
  workspaceSecret: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  jobId: string;
  workerId: string;
  mediaType:
    | "application/pdf"
    | "text/plain"
    | "text/markdown"
    | "text/x-markdown"
    | "text/html";
  bytes: Uint8Array;
  agentIds: string[];
  signal: AbortSignal;
}) {
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const mappings = [];
  for (const agentId of [...new Set(input.agentIds)].sort()) {
    const client = input.clientForAgent(agentId);
    const workspaceKey = deriveWorkspaceKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
    });
    const documentKey = deriveDocumentKey({
      secret: input.workspaceSecret,
      institutionId: input.institutionId,
      agentId,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
    });
    const readiness = await client.getReadiness(workspaceKey, input.signal);
    const row = {
      institution_id: input.institutionId,
      agent_id: agentId,
      source_id: input.sourceId,
      revision_id: input.revisionId,
      workspace_key: workspaceKey,
      document_key: documentKey,
      content_checksum: contentChecksum,
      pipeline_hash: readiness.pipelineHash,
      state: "pending" as const,
    };
    const { error: insertError } = await input.db
      .from("lightrag_document_mappings")
      .insert(row);
    if (insertError && insertError.code !== "23505") throw insertError;
    const { data: mapping, error } = await input.db
      .from("lightrag_document_mappings")
      .select("id,workspace_key,document_key,content_checksum,pipeline_hash,state")
      .eq("workspace_key", workspaceKey)
      .eq("document_key", documentKey)
      .single();
    if (error) throw error;
    if (
      mapping.content_checksum !== contentChecksum ||
      mapping.pipeline_hash !== readiness.pipelineHash
    ) {
      throw Object.assign(new Error("PIPELINE_PROFILE_MISMATCH"), {
        code: "PIPELINE_PROFILE_MISMATCH",
        retryable: false,
      });
    }

    await client.uploadDocument(
      workspaceKey,
      {
        documentKey,
        filename: documentKey,
        mediaType: input.mediaType,
        contentChecksum,
        pipelineHash: readiness.pipelineHash,
      },
      input.bytes,
      mutationIdempotencyKey("insert", mapping.id, contentChecksum, readiness.pipelineHash),
      input.signal,
    );
    for (;;) {
      const status = await client.getDocument(workspaceKey, documentKey, input.signal);
      await input.db.from("lightrag_document_mappings").update({
        state: status.status,
        adapter_status: status,
        last_error: status.failure,
        updated_at: new Date().toISOString(),
      }).eq("id", mapping.id).eq("institution_id", input.institutionId);
      if (status.status === "processed") break;
      if (status.status === "failed") {
        throw Object.assign(new Error(status.failure?.code ?? "PROCESSING_FAILED"), {
          code: status.failure?.code ?? "PROCESSING_FAILED",
          retryable: status.failure?.retryable ?? true,
        });
      }
      await pause(input.signal);
    }
    mappings.push({ ...mapping, contentChecksum, pipelineHash: readiness.pipelineHash });
  }

  const { error: activationError } = await input.db.rpc("activate_lightrag_revision", {
    job_id: input.jobId,
    worker_id: input.workerId,
    expected_mapping_ids: mappings.map((mapping) => mapping.id),
  });
  if (activationError) throw activationError;
  return mappings;
}

export async function deleteMappedDocument(input: {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  jobId: string;
  workerId: string;
  mapping: {
    id: string;
    institution_id: string;
    workspace_key: string;
    document_key: string;
    content_checksum: string;
    pipeline_hash: string;
  };
  signal: AbortSignal;
}) {
  await input.client.deleteDocument(
    input.mapping.workspace_key,
    input.mapping.document_key,
    mutationIdempotencyKey(
      "delete",
      input.mapping.id,
      input.mapping.content_checksum,
      input.mapping.pipeline_hash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(
      input.mapping.workspace_key,
      input.mapping.document_key,
      input.signal,
    );
    if (status.status === "deleted") break;
    if (status.status === "failed") {
      throw Object.assign(new Error("DELETE_FAILED"), { code: "DELETE_FAILED", retryable: true });
    }
    await pause(input.signal);
  }
  const { error } = await input.db.rpc("complete_lightrag_document_delete", {
    job_id: input.jobId,
    worker_id: input.workerId,
    mapping_id: input.mapping.id,
  });
  if (error) throw error;
}

export function mutationIdempotencyKey(
  operation: "insert" | "delete",
  mappingId: string,
  checksum: string,
  pipelineHash: string,
) {
  const bytes = createHash("sha256")
    .update(`${operation}:v1:${mappingId}:${checksum}:${pipelineHash}`)
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
```

Add `getReadiness(workspaceKey)` to `client.ts` using the same signed empty-body request and a strict `readinessSchema`. It must require the expected LightRAG commit, storage types, model names, `bge-m3` dimension `1024`, prefix policy `none`, and return `pipelineHash`. A mismatch is a non-retryable `PIPELINE_PROFILE_MISMATCH`, so a release cannot silently mix embeddings or parser policy.

- [ ] **Step 4: Route claimed jobs through the new lifecycle**

Replace the old imports in `worker/knowledge-worker.ts`:

```ts
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import { classifyKnowledgeFailure, InputFailure } from "@/lib/knowledge/retry";
import { cleanupSupersededSourceFiles } from "@/lib/knowledge/service";
import { LightRagClient } from "@/lib/lightrag/client";
import { indexRevisionForScopes, deleteMappedDocument } from "@/lib/lightrag/lifecycle";
import { serverEnv } from "@/lib/env";
```

Expand the claimed shape and replace the body after lease renewal is established with:

```ts
type ClaimedJob = {
  id: string;
  institution_id: string;
  source_id: string;
  revision_id: string;
  operation: "index_revision" | "delete_document";
  mapping_id: string | null;
};

const env = serverEnv();
const clientFor = (institutionId: string, agentId: string) =>
  new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 20_000,
  });

if (job.operation === "delete_document") {
  if (!job.mapping_id) throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
  const { data: mapping, error } = await supabase
    .from("lightrag_document_mappings")
    .select("id,institution_id,agent_id,workspace_key,document_key,content_checksum,pipeline_hash")
    .eq("id", job.mapping_id)
    .eq("institution_id", job.institution_id)
    .single();
  if (error || !mapping) throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
  await deleteMappedDocument({
    db: supabase,
    client: clientFor(job.institution_id, mapping.agent_id),
    jobId: job.id,
    workerId: this.workerId,
    mapping,
    signal: controller.signal,
  });
  return;
}

const { source, bytes, mimeType } = await acquireSourceBytes(supabase, job, controller.signal);
const { data: scopes, error: scopeError } = await supabase
  .from("agent_knowledge_scopes")
  .select("agent_id")
  .eq("source_id", job.source_id)
  .eq("institution_id", job.institution_id);
if (scopeError) throw scopeError;
const scopedAgentIds = [...new Set((scopes ?? []).map((scope) => scope.agent_id))];
const { data: agents, error: agentError } = scopedAgentIds.length === 0
  ? { data: [], error: null }
  : await supabase
      .from("agents")
      .select("id,active_version_id,status")
      .eq("institution_id", job.institution_id)
      .in("id", scopedAgentIds);
if (agentError) throw agentError;
const agentIds = (agents ?? [])
  .filter((agent) => agent.active_version_id !== null && agent.status === "published")
  .map((agent) => agent.id);
await indexRevisionForScopes({
  db: supabase,
  clientForAgent: (agentId) => clientFor(job.institution_id, agentId),
  workspaceSecret: env.LIGHTRAG_WORKSPACE_SECRET,
  institutionId: job.institution_id,
  sourceId: job.source_id,
  revisionId: job.revision_id,
  jobId: job.id,
  workerId: this.workerId,
  mediaType: normalizeKnowledgeMediaType(mimeType),
  bytes,
  agentIds,
  signal: controller.signal,
});
if (source.kind === "file" && source.active_revision_id !== null) {
  try {
    await cleanupSupersededSourceFiles({
      institutionId: job.institution_id,
      sourceId: job.source_id,
      activatedRevisionId: job.revision_id,
    });
  } catch (cleanupError) {
    const failure = classifyKnowledgeFailure(cleanupError);
    console.error("knowledge-worker post-activation cleanup failed", JSON.stringify({
      jobId: job.id,
      code: failure.code,
      retryable: failure.retryable,
    }));
  }
}
```

Move the existing file download, text encoding, and `fetchPublicDocument()` branches into these exact helpers:

```ts
async function acquireSourceBytes(
  supabase: ReturnType<typeof createAdminSupabase>,
  job: ClaimedJob,
  signal: AbortSignal,
) {
  const { data: source, error } = await supabase
    .from("knowledge_sources")
    .select("id,institution_id,kind,title,storage_path,content_text,source_url,mime_type,active_revision_id,is_active")
    .eq("id", job.source_id)
    .eq("institution_id", job.institution_id)
    .single();
  if (error || !source || !source.is_active) {
    throw new InputFailure(
      "JOB_TENANT_MISMATCH",
      "Pekerjaan dan sumber pengetahuan tidak berada pada instansi yang sama.",
    );
  }
  if (signal.aborted) throw signal.reason;
  if (source.kind === "file") {
    if (!source.storage_path || !source.mime_type) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Metadata file sumber tidak lengkap.");
    }
    const result = await supabase.storage.from(BUCKET).download(source.storage_path);
    if (result.error || !result.data) {
      throw Object.assign(new Error("STORAGE_DOWNLOAD"), { code: "STORAGE_DOWNLOAD" });
    }
    const bytes = new Uint8Array(await result.data.arrayBuffer());
    if (signal.aborted) throw signal.reason;
    return {
      source,
      bytes,
      mimeType: source.mime_type,
    };
  }
  if (source.kind === "text") {
    if (!source.content_text) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Teks sumber kosong.");
    }
    return {
      source,
      bytes: new TextEncoder().encode(source.content_text),
      mimeType: "text/plain",
    };
  }
  if (!source.source_url) {
    throw new InputFailure("URL_INVALID", "URL sumber tidak tersedia.");
  }
  const remote = await fetchPublicDocument(source.source_url, { signal });
  if (signal.aborted) throw signal.reason;
  return { source, bytes: remote.bytes, mimeType: remote.contentType };
}

function normalizeKnowledgeMediaType(value: string) {
  const normalized = value.split(";", 1)[0].trim().toLowerCase();
  if (normalized === "application/pdf" || normalized === "text/plain" ||
      normalized === "text/markdown" || normalized === "text/x-markdown" ||
      normalized === "text/html") return normalized;
  throw new InputFailure(
    "UNSUPPORTED_MEDIA_TYPE",
    "Jenis dokumen belum didukung oleh pemrosesan pengetahuan.",
  );
}
```

Extend `UrlPolicyDependencies` with `signal?: AbortSignal`. In
`fetchPublicDocument()`, combine it with the existing total-timeout controller
using `AbortSignal.any`, and pass the combined signal through DNS waits, fetch,
redirect cleanup, and bounded body reads. Preserve `URL_TIMEOUT` only when the
internal timer fired; when the supplied signal fired, rethrow its reason so
lease loss remains `LEASE_LOST`. Add `url-policy.test.ts` coverage proving an
external abort cancels DNS, response-body, and redirect work without weakening
the existing DNS rebinding/SSRF checks.

Remove `extractKnowledge`, `ingestKnowledgeRevision`, LlamaIndex batch IDs, chunk text, and document-location construction.

Update `classifyKnowledgeFailure()` with explicit classes:

```ts
const RETRYABLE_LIGHTRAG = new Set([
  "OVERLOADED", "DEPENDENCY_UNAVAILABLE", "PARSER_UNAVAILABLE",
  "MODEL_UNAVAILABLE", "RERANKER_UNAVAILABLE", "DATABASE_UNAVAILABLE",
  "PROCESSING_TIMEOUT", "PROCESSING_FAILED", "DELETE_FAILED",
]);
const TERMINAL_LIGHTRAG = new Set([
  "INVALID_DOCUMENT", "UNSUPPORTED_MEDIA_TYPE", "DOCUMENT_LIMIT_EXCEEDED",
  "PIPELINE_PROFILE_MISMATCH", "REFERENCE_SCOPE_MISMATCH",
]);
```

Every retryable failure goes back through `fail_knowledge_job`; insert jobs stop at their configured maximum, while delete jobs retain `max_attempts = null` and continue with bounded exponential backoff until adapter confirmation.

- [ ] **Step 5: Make deactivation enqueue deletes instead of erasing serving state**

Replace the `deactivate_knowledge_source` call in `deleteSource()` with:

```ts
const { error } = await rpc("request_lightrag_source_deactivation", {
  actor_id: input.actorId,
  target_institution_id: input.institutionId,
  source_id: input.sourceId,
});
if (error) throw error;
```

Return `202`/pending semantics to the route/UI. The source remains `is_active = true` with `serving_state = pending_deactivation` until the final mapping delete transaction sets it to `deactivated`; storage-file cleanup happens only after that transition. Do not delete the Supabase source row as part of this request.

- [ ] **Step 6: Verify worker lease, retry, revision, and deactivation behavior**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-lifecycle.test.ts \
  tests/unit/knowledge-worker.test.ts \
  tests/unit/knowledge-service.test.ts \
  tests/unit/url-policy.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all tests PASS, including:

- two agents receive different workspace/document keys;
- a successfully processed agent scope survives a retry caused by another scope;
- the active revision changes only after every current scope is `processed`;
- the old mapping remains queryable in `deleting` until deletion succeeds;
- lease loss aborts upload/poll without activating;
- source deactivation remains pending through transient AI-plane downtime.

- [ ] **Step 7: Commit the lifecycle cut-in**

```bash
git add systems/platform/web/lib/lightrag/lifecycle.ts systems/platform/web/lib/knowledge systems/platform/web/worker/knowledge-worker.ts systems/platform/web/tests/unit/lightrag-lifecycle.test.ts systems/platform/web/tests/unit/knowledge-worker.test.ts
git commit -m "feat: route knowledge lifecycle through LightRAG"
```

---

### Task 11: Replace Only the Gov-Agent Information Path

**Files:**
- Create: `systems/platform/web/lib/lightrag/information.ts`
- Create: `systems/platform/web/tests/unit/lightrag-information.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/published-agent.ts`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/sandbox/production.ts`
- Modify: `systems/platform/web/lib/sandbox/orchestrator.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-workflow.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Modify: `systems/platform/web/tests/unit/sandbox-orchestrator.test.ts`

**Interfaces:**
- Consumes: sanitized informational text plus the immutable published institution/agent identity.
- Produces: already synthesized grounded text, validated citations, and live callbacks; it does not accept NIK, vault references, citizen profiles, MCP payloads, status inputs, submission inputs, or raw Platform scope IDs in the AI request body.

- [ ] **Step 1: Write failing one-call, reference-order, and privacy tests**

Create `systems/platform/web/tests/unit/lightrag-information.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { answerInformation } from "@/lib/lightrag/information";
import type { LightRagClient } from "@/lib/lightrag/client";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 7).toString("base64"),
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "s".repeat(40),
    LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 9).toString("base64"),
  }),
}));

function fakeQueryClient(events: Array<Record<string, unknown>>) {
  const queryStream = vi.fn(async function* () {
    for (const event of events) yield event;
  });
  return { queryStream } as unknown as LightRagClient & {
    queryStream: typeof queryStream;
  };
}

const noEvidenceEvents = () => [
  { version: 1, type: "references", references: [] },
  { version: 1, type: "done", finishReason: "no_evidence" },
];

function infoInput(overrides: Record<string, unknown> = {}) {
  return {
    query: "Apa kebijakannya?",
    institutionId: "00000000-0000-4000-8000-000000000001",
    agentId: "00000000-0000-4000-8000-000000000002",
    signal: AbortSignal.timeout(5_000),
    onCitation: vi.fn(),
    onToken: vi.fn(),
    projectCitations: vi.fn(async () => []),
    ...overrides,
  } as never;
}

describe("answerInformation", () => {
  it("validates every reference before forwarding any answer delta", async () => {
    const order: string[] = [];
    const client = fakeQueryClient([
      { version: 1, type: "references", references: [{ referenceId: "1", documentKey: "a".repeat(64) }] },
      { version: 1, type: "token", delta: "Jawaban " },
      { version: 1, type: "token", delta: "resmi." },
      { version: 1, type: "done", finishReason: "stop" },
    ]);
    const project = vi.fn(async () => {
      order.push("validated");
      return [{ sourceId: "source-1", title: "Policy", location: { type: "url" } }];
    });
    const result = await answerInformation(infoInput({
      client, projectCitations: project,
      onCitation: () => order.push("citation"),
      onToken: (delta) => order.push(`token:${delta}`),
    }));
    expect(order).toEqual(["validated", "citation", "token:Jawaban ", "token:resmi."]);
    expect(result.text).toBe("Jawaban resmi.");
    expect(client.queryStream).toHaveBeenCalledOnce();
  });

  it("sends only sanitized query text in the adapter body", async () => {
    const client = fakeQueryClient(noEvidenceEvents());
    await answerInformation(infoInput({
      client,
      query: "status NIK [REDACTED]",
      institutionId: "00000000-0000-4000-8000-000000000001",
      agentId: "00000000-0000-4000-8000-000000000002",
    }));
    expect(client.queryStream.mock.calls[0][1]).toBe("status NIK [REDACTED]");
    expect(JSON.stringify(client.queryStream.mock.calls[0])).not.toContain("00000000");
  });
});
```

Extend `gov-agent-workflow.test.ts`:

```ts
it.each(["status", "submit"] as const)(
  "%s path never calls the LightRAG information boundary",
  async (intent) => {
    const answerInformation = vi.fn();
    await runGovAgentWorkflow(workflowInput({
      classifyIntent: async () => ({
        intent,
        selectedSkillId: intent === "submit" ? "skill-1" : null,
        statusLookupKind: intent === "status" ? "ticket" : null,
        safeNextQuestion: null,
      }),
      answerInformation,
    }));
    expect(answerInformation).not.toHaveBeenCalled();
  },
);
```

- [ ] **Step 2: Run the information/workflow tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-information.test.ts tests/unit/gov-agent-workflow.test.ts
```

Expected: FAIL because the information boundary and callback do not exist.

- [ ] **Step 3: Implement one LightRAG stream with a pre-token citation gate**

Create `systems/platform/web/lib/lightrag/information.ts`:

```ts
import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { deriveWorkspaceKey } from "./keys";
import { LightRagClient } from "./client";
import { projectCitations as defaultProjectCitations } from "./citations";

type Citation = {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
};

export async function answerInformation(input: {
  query: string;
  institutionId: string;
  agentId: string;
  signal: AbortSignal;
  onCitation(citation: Citation): void;
  onToken(delta: string): void;
  client?: LightRagClient;
  projectCitations?: typeof defaultProjectCitations;
}) {
  const env = serverEnv();
  const workspaceKey = deriveWorkspaceKey({
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    institutionId: input.institutionId,
    agentId: input.agentId,
  });
  const client = input.client ?? new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 20_000,
  });
  const citationGate = input.projectCitations ?? defaultProjectCitations;
  let citations: Citation[] | null = null;
  let text = "";
  for await (const event of client.queryStream(workspaceKey, input.query, input.signal)) {
    if (event.type === "references") {
      citations = event.references.length === 0
        ? []
        : await citationGate(createAdminSupabase(), {
            institutionId: input.institutionId,
            agentId: input.agentId,
            references: event.references,
          });
      if (citations.length !== event.references.length) {
        throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
          code: "REFERENCE_SCOPE_MISMATCH",
        });
      }
      for (const citation of citations) input.onCitation(citation);
    } else if (event.type === "token") {
      if (citations === null) throw new Error("INVALID_STREAM_ORDER");
      text += event.delta;
      input.onToken(event.delta);
    } else if (event.type === "error") {
      throw Object.assign(new Error(event.code), {
        code: event.code,
        retryable: event.retryable,
      });
    } else if (event.finishReason === "no_evidence") {
      return { text: "", citations: [] };
    }
  }
  if (!citations || !text) {
    throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
  }
  return { text, citations };
}
```

- [ ] **Step 4: Load active opaque document scopes**

In `published-agent.ts`, replace `batchId` in `PublishedGovAgent.skills[].sourceScopes` with `documentKey`, change the resolver signature to `loadActiveSourceScopes(institutionId, agentId, sourceIds)`, pass the resolved `agentId` from `loadPublishedGovAgent()`, and use:

```ts
const { data: mappings, error } = await supabase
  .from("lightrag_document_mappings")
  .select("source_id,revision_id,document_key,state")
  .eq("institution_id", institutionId)
  .eq("agent_id", agentId)
  .in("source_id", sourceIds)
  .eq("state", "serving");
```

Build exactly one `{ sourceId, revisionId, documentKey }` for each source whose `knowledge_sources.active_revision_id` equals the mapping revision and whose source `serving_state` is `serving` or `pending_deactivation`. Treat missing mappings as unavailable knowledge, not as a reason to fall back to LlamaIndex.

- [ ] **Step 5: Inject the information callback without changing deterministic branches**

In `WorkflowRunInput`, replace `synthesizeResponse` with:

```ts
answerInformation?: (input: {
  query: string;
  institutionId: string;
  agentId: string;
  signal: AbortSignal;
  onCitation(citation: NewSafeMessage["citations"][number]): void;
  onToken(delta: string): void;
}) => Promise<{ text: string; citations: NewSafeMessage["citations"] }>;
onEvent?: (event: StreamEvent) => void;
```

Immediately after `events` is created, add:

```ts
const record = (event: StreamEvent) => {
  events.push(event);
  if (event.type !== "session" && event.type !== "done") input.onEvent?.(event);
};
events.push(emitSession(conversationId, 1));
record(emitState(currentSnapshot.state));
```

Remove the old two initial `events.push` calls, then mechanically replace every remaining `events.push(event)`/`events.push(emitX(...))` in the workflow with `record(event)`/`record(emitX(...))`. `done` remains buffered because it requires the committed repository version; every other existing state, prompt, citation, token, and safe error is delivered in its original order.

In only the `decision.intent === "information"` branch, replace the old synthesis block with:

```ts
const answeringEvent = emitState("answering");
record(answeringEvent);
const answer = input.answerInformation ?? defaultAnswerInformation;
const liveCitations: NewSafeMessage["citations"] = [];
const result = await answer({
  query: sanitized,
  institutionId: published.institutionId,
  agentId: published.agentId,
  signal,
  onCitation: (citation) => {
    liveCitations.push(citation);
    const event = emitCitation(citation);
    record(event);
  },
  onToken: (delta) => {
    const event = emitToken(delta);
    record(event);
  },
});
if (result.text.length === 0 || liveCitations.length === 0) {
  const messageId = uuid();
  const fallbackEvent = emitToken(published.fallbackMessage);
  record(fallbackEvent);
  messages.push({
    id: messageId,
    role: "assistant",
    content: published.fallbackMessage,
    status: "committed",
    citations: [],
  });
  record(emitError("RETRIEVAL_EMPTY"));
  record(emitDone(messageId, "completed", 2));
  return {
    snapshot: snapshotWithState("completed", newSnapshot),
    engineSnapshot: input.engineSnapshot,
    events,
    messages,
    audit: {
      action: "information_no_evidence",
      state: "completed",
      timestamp: new Date().toISOString(),
      correlationId,
    },
    terminal: true,
    mutationOutcome: "none",
  };
}
const messageId = uuid();
messages.push({
  id: messageId,
  role: "assistant",
  content: result.text,
  status: "committed",
  citations: liveCitations,
});
```

Retain the existing completion state/audit/commit logic after that block. Import `answerInformation as defaultAnswerInformation` from `@/lib/lightrag/information`. Do not modify consent, vault, field collection, confirmation, MCP execution, mutation uncertainty, or status routing.

In `service.ts`, pass:

```ts
const liveEvents = new Set<StreamEvent>();
boundary = await runGovAgentWorkflow({
  snapshot: storedSnapshot ? storedSnapshot.workflowSnapshot as WorkflowSnapshot : null,
  engineSnapshot: storedSnapshot?.workflowEngineSnapshot ?? null,
  turn: request.input,
  published,
  conversationId,
  correlationId,
  signal,
  onEvent: (event) => {
    liveEvents.add(event);
    enqueue(event);
  },
});
for (const event of boundary.events) {
  if (
    event.type !== "session" &&
    event.type !== "done" &&
    !liveEvents.has(event)
  ) enqueue(event);
}
```

This preserves the repository transaction boundary: answer deltas are live, but the committed message and citations still become durable together. If persistence fails after tokens, emit the existing safe terminal error and never retry synthesis inside the same turn.

- [ ] **Step 6: Point the sandbox knowledge answer at the same boundary**

Replace the sandbox’s direct LlamaIndex model/retrieval construction with an injected `answerInformation` dependency using the sandbox agent’s institution/agent identity. Keep the sandbox no-side-effect policy, apply the same citation gate, and remove its `createLlamaIndexModels()`/`retrievePublishedKnowledge()` imports. Its status/MCP simulation paths remain unchanged.

- [ ] **Step 7: Run Gov-Agent and sandbox regression tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-information.test.ts \
  tests/unit/gov-agent-workflow.test.ts \
  tests/unit/gov-agent-service.test.ts \
  tests/unit/sandbox-orchestrator.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all tests PASS and assert:

- citation events precede the first token;
- tokens arrive before LightRAG finishes the complete answer;
- one information turn makes one LightRAG query and no second synthesis;
- NIK-like text is redacted before the information callback;
- status, submission, consent, vault, MCP, and mutation paths make zero adapter calls;
- a reference mismatch rejects the complete streamed answer;
- sandbox and production use the same information boundary.

- [ ] **Step 8: Commit the narrow Gov-Agent cutover**

```bash
git add systems/platform/web/lib/lightrag/information.ts systems/platform/web/lib/gov-agent systems/platform/web/lib/sandbox systems/platform/web/tests/unit
git commit -m "feat: stream LightRAG information answers"
```

---

### Task 12: Package the Five-Service AI Data Plane

**Files:**
- Create: `systems/ai-plane/adapter.Dockerfile`
- Create: `systems/ai-plane/postgres/Dockerfile`
- Create: `systems/ai-plane/mineru/Dockerfile`
- Create: `systems/ai-plane/mineru/mineru.json`
- Create: `systems/ai-plane/compose.yml`
- Create: `systems/ai-plane/compose.test.yml`
- Create: `systems/ai-plane/scripts/backup.sh`
- Create: `systems/ai-plane/scripts/restore.sh`
- Create: `systems/ai-plane/tests/integration/test_compose_profile.py`
- Create: `systems/ai-plane/tests/integration/test_restore.py`
- Create: `systems/ai-plane/tests/fixtures/compose.env`

**Interfaces:**
- Consumes: host Ollama on `11434`, NVIDIA runtime, pinned upstream source revisions/images, secrets from an external env file, and user-home volume paths.
- Produces: exactly five project-owned services under Compose project `faishal-gemastik-ai-plane`, with only adapter `127.0.0.1:9621` published.

- [ ] **Step 1: Write failing static topology tests**

Create `systems/ai-plane/tests/integration/test_compose_profile.py`:

```python
from pathlib import Path

import yaml

ROOT = Path(__file__).parents[2]


def test_compose_owns_exactly_five_services_and_one_loopback_port() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["name"] == "faishal-gemastik-ai-plane"
    assert set(compose["services"]) == {
        "lightrag-adapter", "lightrag-postgres", "mineru",
        "vllm-reranker", "postgres-backup"
    }
    ports = {
        name: service.get("ports", [])
        for name, service in compose["services"].items()
        if service.get("ports")
    }
    assert ports == {"lightrag-adapter": ["127.0.0.1:9621:9621"]}
    assert compose["services"]["lightrag-adapter"]["extra_hosts"] == [
        "host.docker.internal:host-gateway"
    ]


def test_every_runtime_has_security_and_resource_bounds() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    for name, service in compose["services"].items():
        assert service["security_opt"] == ["no-new-privileges:true"]
        assert service["cap_drop"] == ["ALL"]
        assert service["read_only"] is True
        assert service["pids_limit"] > 0
        assert "mem_limit" in service
        assert "healthcheck" in service
```

- [ ] **Step 2: Run topology tests and verify RED**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/integration/test_compose_profile.py -q
```

Expected: FAIL because `compose.yml` does not exist.

- [ ] **Step 3: Pin the adapter and PostgreSQL builds**

Create `systems/ai-plane/adapter.Dockerfile`:

```dockerfile
FROM python:3.13.5-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends git libmagic1 \
 && rm -rf /var/lib/apt/lists/*
RUN addgroup --system --gid 10001 adapter \
 && adduser --system --uid 10001 --ingroup adapter --home /app adapter
WORKDIR /app
COPY pyproject.toml /app/pyproject.toml
COPY app /app/app
RUN pip install . \
 && apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*
USER 10001:10001
EXPOSE 9621
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "9621", "--no-access-log"]
```

Create `systems/ai-plane/postgres/Dockerfile`:

```dockerfile
FROM postgres:16.6-bookworm
ARG PGVECTOR_REF=159b79aaad5983fb7459c1e3df2897fbb2d11788
ARG AGE_REF=2db2f060c4c9265a14d40f007eb8c56febf31e4c
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl flex bison \
      libreadline-dev zlib1g-dev postgresql-server-dev-16 \
 && mkdir -p /usr/src/pgvector /usr/src/age \
 && curl -fsSL "https://github.com/pgvector/pgvector/archive/${PGVECTOR_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/pgvector \
 && make -C /usr/src/pgvector -j2 \
 && make -C /usr/src/pgvector install \
 && curl -fsSL "https://github.com/apache/age/archive/${AGE_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/age \
 && make -C /usr/src/age -j2 PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && make -C /usr/src/age install PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && rm -rf /usr/src/pgvector /usr/src/age /var/lib/apt/lists/* \
 && apt-get purge -y --auto-remove build-essential curl flex bison postgresql-server-dev-16
```

The pgvector commit is the verified `v0.8.5` tag target and the AGE commit is
the verified `PG16/v1.6.0-rc0` tag target. The release manifest records the
resulting image digest; runtime deployment always selects that digest, not a
floating local tag.

- [ ] **Step 4: Pin MinerU and disable external model access**

Create `systems/ai-plane/mineru/Dockerfile`:

```dockerfile
FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04
ARG MINERU_REF=0dfc9460cd9ab693b9af60ae3fbffd7bc111b062
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git python3 python3-pip \
 && pip3 install --break-system-packages \
      "mineru[core] @ git+https://github.com/opendatalab/MinerU.git@${MINERU_REF}" \
 && apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*
COPY mineru.json /etc/mineru/mineru.json
RUN useradd --system --uid 10002 --home /var/lib/mineru mineru \
 && mkdir -p /var/lib/mineru /models \
 && chown -R mineru:mineru /var/lib/mineru
WORKDIR /var/lib/mineru
USER 10002:10002
EXPOSE 8000
CMD ["mineru-api", "--host", "0.0.0.0", "--port", "8000"]
```

`MINERU_REF` is the verified commit behind the
`mineru-3.4.4-released` tag; record both names in the release manifest.

Create `systems/ai-plane/mineru/mineru.json`:

```json
{
  "models-dir": {
    "pipeline": "/models/pipeline",
    "vlm": "/models/vlm"
  },
  "model-source": "local",
  "llm-aided-config": {
    "title_aided": {
      "enable": false
    }
  },
  "config_version": "1.3.2"
}
```

These are the actual MinerU 3.4.4 configuration keys. Populate both
`$HOME/gemastik-ai-plane/data/mineru/models/pipeline` and `.../vlm` during
release preparation and verify their signed manifest before starting. The
runtime container has no writeable model directory, sets
`MINERU_MODEL_SOURCE=local`, and does not pass MinerU's
`--allow-public-http-client` option, so public-bound HTTP-client backends remain
disabled.

- [ ] **Step 5: Define the exact Compose topology**

Create `systems/ai-plane/compose.yml`:

```yaml
name: faishal-gemastik-ai-plane

x-runtime: &runtime
  restart: unless-stopped
  security_opt: ["no-new-privileges:true"]
  cap_drop: ["ALL"]
  init: true

services:
  lightrag-adapter:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "gemastik/lightrag-adapter:${AI_PLANE_RELEASE_SHA:?AI_PLANE_RELEASE_SHA required}"
    build:
      context: .
      dockerfile: adapter.Dockerfile
    env_file: ["${AI_PLANE_ENV_FILE:-.env}"]
    environment:
      HOME: /tmp
      LIGHTRAG_PARSER: "pdf:mineru-iteP,*:legacy-R"
      LIGHTRAG_COMMIT: "950161873b5b6f133cc9c2913a0fd0e61120c207"
      MINERU_API_MODE: local
      MINERU_LOCAL_ENDPOINT: http://mineru:8000
      MINERU_LOCAL_BACKEND: hybrid-auto-engine
      MINERU_LOCAL_IMAGE_ANALYSIS: "true"
      MINERU_ENABLE_TABLE: "true"
      MINERU_ENABLE_FORMULA: "true"
      MAX_PARALLEL_INSERT: "1"
      MAX_PARALLEL_PARSE_MINERU: "1"
      MAX_PARALLEL_ANALYZE: "1"
    extra_hosts: ["host.docker.internal:host-gateway"]
    depends_on:
      lightrag-postgres: { condition: service_healthy }
      mineru: { condition: service_healthy }
      vllm-reranker: { condition: service_healthy }
    ports: ["127.0.0.1:9621:9621"]
    volumes:
      - "${AI_PLANE_HOME}/data/lightrag:/var/lib/lightrag"
    read_only: true
    tmpfs: ["/tmp:size=512m,mode=1777"]
    pids_limit: 512
    mem_limit: 4g
    healthcheck:
      test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9621/health', timeout=2)"]
      interval: 10s
      timeout: 3s
      retries: 12

  lightrag-postgres:
    <<: *runtime
    image: "gemastik/lightrag-postgres:${AI_PLANE_RELEASE_SHA:?AI_PLANE_RELEASE_SHA required}"
    build:
      context: postgres
    env_file: ["${AI_PLANE_ENV_FILE:-.env}"]
    command:
      - postgres
      - -c
      - shared_preload_libraries=age
      - -c
      - max_connections=40
    volumes:
      - "${AI_PLANE_HOME}/data/postgres:/var/lib/postgresql/data"
      - "./migrations:/docker-entrypoint-initdb.d:ro"
    tmpfs: ["/tmp:size=128m", "/run/postgresql:size=16m"]
    read_only: true
    cap_add: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"]
    pids_limit: 256
    mem_limit: 6g
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \"$${POSTGRES_USER}\" -d \"$${POSTGRES_DATABASE}\""]
      interval: 10s
      timeout: 3s
      retries: 20

  mineru:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "gemastik/mineru:${AI_PLANE_RELEASE_SHA:?AI_PLANE_RELEASE_SHA required}"
    build:
      context: mineru
    environment:
      HOME: /var/lib/mineru
      MINERU_TOOLS_CONFIG_JSON: /etc/mineru/mineru.json
      MINERU_MODEL_SOURCE: local
      MINERU_API_ENABLE_FASTAPI_DOCS: "0"
      MINERU_API_DISABLE_ACCESS_LOG: "1"
      HF_HUB_OFFLINE: "1"
      TRANSFORMERS_OFFLINE: "1"
      CUDA_VISIBLE_DEVICES: "0"
    volumes:
      - "${AI_PLANE_HOME}/data/mineru/models:/models:ro"
      - "${AI_PLANE_HOME}/data/mineru:/var/lib/mineru"
    tmpfs: ["/tmp:size=2g,mode=1777"]
    read_only: true
    pids_limit: 1024
    mem_limit: 8g
    gpus:
      - driver: nvidia
        device_ids: ["0"]
        capabilities: ["gpu"]
    healthcheck:
      test: ["CMD", "python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"]
      interval: 20s
      timeout: 5s
      retries: 30

  vllm-reranker:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "vllm/vllm-openai:v0.25.1"
    command:
      - --model
      - /models/bge-reranker-v2-m3
      - --served-model-name
      - BAAI/bge-reranker-v2-m3
      - --runner
      - pooling
      - --convert
      - classify
      - --host
      - 0.0.0.0
      - --port
      - "8000"
      - --no-enable-log-requests
    environment:
      HOME: /tmp
      HF_HUB_OFFLINE: "1"
      TRANSFORMERS_OFFLINE: "1"
      CUDA_VISIBLE_DEVICES: "1"
    volumes:
      - "${AI_PLANE_HOME}/data/reranker/models/bge-reranker-v2-m3:/models/bge-reranker-v2-m3:ro"
    tmpfs: ["/tmp:size=1g,mode=1777"]
    read_only: true
    pids_limit: 1024
    mem_limit: 6g
    gpus:
      - driver: nvidia
        device_ids: ["1"]
        capabilities: ["gpu"]
    healthcheck:
      test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"]
      interval: 20s
      timeout: 5s
      retries: 30

  postgres-backup:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "postgres:16.6-bookworm"
    env_file: ["${AI_PLANE_ENV_FILE:-.env}"]
    environment:
      HOME: /tmp
    entrypoint: ["/opt/ai-plane/backup.sh"]
    volumes:
      - "./scripts/backup.sh:/opt/ai-plane/backup.sh:ro"
      - "./scripts/restore.sh:/opt/ai-plane/restore.sh:ro"
      - "${AI_PLANE_HOME}/backups:/backups"
    depends_on:
      lightrag-postgres: { condition: service_healthy }
    read_only: true
    tmpfs: ["/tmp:size=16m"]
    pids_limit: 64
    mem_limit: 512m
    healthcheck:
      test: ["CMD-SHELL", "test -f /tmp/backup-loop-alive && find /tmp/backup-loop-alive -mmin -65 | grep -q ."]
      interval: 5m
      timeout: 3s
      retries: 2
```

Compose interpolation receives an absolute `AI_PLANE_HOME`; the release script rejects empty, `/`, `$HOME`, or a non-`gemastik-ai-plane` basename before invoking Compose. No service uses `privileged`, host networking, Docker socket access, or a published dependency port.

- [ ] **Step 6: Add backup, restore, and test-only loopback exposure**

Create `systems/ai-plane/scripts/backup.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
umask 077
export PGPASSWORD="$POSTGRES_PASSWORD"
while true; do
  touch /tmp/backup-loop-alive
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  target="/backups/lightrag-${stamp}.dump"
  pg_dump --format=custom --no-owner --no-acl \
    --host lightrag-postgres \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DATABASE" \
    --file "$target"
  sha256sum "$target" > "${target}.sha256"
  find /backups -type f -name 'lightrag-*.dump*' -mtime +14 -delete
  sleep 3600
done
```

Create `systems/ai-plane/scripts/restore.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
export PGPASSWORD="$POSTGRES_PASSWORD"
if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo "usage: restore.sh /backups/lightrag-TIMESTAMP.dump" >&2
  exit 64
fi
sha256sum --check "$1.sha256"
pg_restore --clean --if-exists --no-owner --no-acl \
  --host lightrag-postgres \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DATABASE" \
  "$1"
```

Create `systems/ai-plane/compose.test.yml`:

```yaml
services:
  lightrag-postgres:
    ports: ["127.0.0.1:55432:5432"]
  mineru:
    ports: ["127.0.0.1:58000:8000"]
  vllm-reranker:
    ports: ["127.0.0.1:58001:8000"]
```

Create `systems/ai-plane/tests/fixtures/compose.env` with test-only values:

```dotenv
AI_PLANE_SERVICE_TOKEN=ssssssssssssssssssssssssssssssssssssssss
AI_PLANE_RELEASE_SHA=0000000000000000000000000000000000000000
AI_PLANE_UID=1000
AI_PLANE_GID=1000
AI_PLANE_SIGNING_SECRET=CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=
POSTGRES_USER=lightrag
POSTGRES_PASSWORD=test-only-test-only-test-only-123
POSTGRES_DATABASE=lightrag
AI_PLANE_OLLAMA_URL=http://host.docker.internal:11434
AI_PLANE_MINERU_URL=http://mineru:8000
AI_PLANE_RERANK_URL=http://vllm-reranker:8000/v1/rerank
```

Also add this required interpolation variable to the production
`systems/ai-plane/.env.example`; the release command replaces it with the
verified source commit:

```dotenv
AI_PLANE_RELEASE_SHA=replace-with-40-character-release-commit
AI_PLANE_UID=replace-with-output-of-id-u
AI_PLANE_GID=replace-with-output-of-id-g
```

The override is used only by local/integration CI and is excluded from the
release archive. Implement `test_restore.py` to create a sentinel row in a
dedicated `restore_probe` table, create a 1024-dimension vector probe and an AGE
vertex in a test graph, invoke `pg_dump --format=custom`, delete the table and
graph, invoke `restore.sh`, and assert the row, vector distance query, and AGE
Cypher query all return. The test must use its own randomly named database,
terminate its connections in cleanup, and never run `--clean` against the shared
development database.

- [ ] **Step 7: Render and run the isolated integration profile**

Run:

```bash
export AI_PLANE_HOME=/tmp/gemastik-ai-plane-integration
export AI_PLANE_ENV_FILE="$PWD/systems/ai-plane/tests/fixtures/compose.env"
export AI_PLANE_RELEASE_SHA=0000000000000000000000000000000000000000
docker compose -f systems/ai-plane/compose.yml -f systems/ai-plane/compose.test.yml config --quiet
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/integration/test_compose_profile.py -q
docker compose -f systems/ai-plane/compose.yml -f systems/ai-plane/compose.test.yml up -d --build
AI_PLANE_INTEGRATION=1 /tmp/gemastik-ai-plane-plan/bin/pytest \
  systems/ai-plane/tests/integration/test_document_pipeline.py \
  systems/ai-plane/tests/integration/test_restore.py -q
AI_PLANE_TEST_DATABASE_URL=postgresql://lightrag:test-only-test-only-test-only-123@127.0.0.1:55432/lightrag \
  /tmp/gemastik-ai-plane-plan/bin/pytest \
  systems/ai-plane/tests/integration/test_security_ledger.py -q
```

Expected: rendered configuration is valid, static topology tests PASS, the real PDF/text pipelines reach `processed`, and backup/restore preserves PostgreSQL, pgvector, and AGE data.

- [ ] **Step 8: Commit the isolated data plane**

```bash
git add systems/ai-plane
git commit -m "feat: package isolated LightRAG data plane"
```

---

### Task 13: Add SSH-Only Platform Connectivity

**Files:**
- Create: `systems/platform/tunnel/Dockerfile`
- Create: `systems/platform/tunnel/entrypoint.sh`
- Create: `systems/platform/tests/tunnel-compose.test.mjs`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/web/lib/env.ts`

**Interfaces:**
- Consumes: a signed connection bundle, the pinned Cloudflare image, a Cloudflare Access SSH hostname, and the AI-server SSH host key.
- Produces: internal-only `ai-plane-tunnel:19621` to AI adapter `127.0.0.1:9621` and `ai-plane-tunnel:11434` to host Ollama; no Platform-side public port is added.

- [ ] **Step 1: Write the failing sidecar topology test**

Create `systems/platform/tests/tunnel-compose.test.mjs`:

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const compose = YAML.parse(readFileSync(new URL("../compose.yml", import.meta.url), "utf8"));
const cloudflared = compose.services["ai-cloudflare-access"];
const tunnel = compose.services["ai-plane-tunnel"];

assert.equal(
  cloudflared.image,
  "cloudflare/cloudflared:2026.6.1@sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283",
);
assert.deepEqual(cloudflared.ports ?? [], []);
assert.deepEqual(tunnel.ports ?? [], []);
assert.match(tunnel.command.join(" "), /19621:127\.0\.0\.1:9621/);
assert.match(tunnel.command.join(" "), /11434:127\.0\.0\.1:11434/);
assert.equal(
  compose.services["platform-web"].environment.LIGHTRAG_ADAPTER_URL,
  "http://ai-plane-tunnel:19621",
);
assert.equal(
  compose.services["platform-knowledge-worker"].environment.LIGHTRAG_ADAPTER_URL,
  "http://ai-plane-tunnel:19621",
);
```

- [ ] **Step 2: Run the topology test and verify RED**

Run:

```bash
node systems/platform/tests/tunnel-compose.test.mjs
```

Expected: FAIL because the sidecars are absent.

- [ ] **Step 3: Build a least-privilege OpenSSH forwarder**

Create `systems/platform/tunnel/Dockerfile`:

```dockerfile
FROM alpine:3.22.1
RUN apk add --no-cache openssh-client netcat-openbsd \
 && addgroup -S -g 10003 tunnel \
 && adduser -S -D -H -u 10003 -G tunnel tunnel
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
USER 10003:10003
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
```

Create `systems/platform/tunnel/entrypoint.sh`:

```sh
#!/bin/sh
set -eu
for path in /run/ai-server/identity /run/ai-server/known_hosts; do
  test -r "$path" || { echo "missing connection material" >&2; exit 78; }
done
case "${AI_SERVER_SSH_USER:-}" in
  ""|*[!a-zA-Z0-9_-]*) echo "invalid SSH user" >&2; exit 78 ;;
esac
exec ssh \
  -NT \
  -p 2222 \
  -i /run/ai-server/identity \
  -o IdentitiesOnly=yes \
  -o UserKnownHostsFile=/run/ai-server/known_hosts \
  -o StrictHostKeyChecking=yes \
  -o "HostKeyAlias=${AI_SERVER_HOSTNAME:-ssh-ai.ebruar.my.id}" \
  -o BatchMode=yes \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 \
  "$@" \
  "${AI_SERVER_SSH_USER}@ai-cloudflare-access"
```

- [ ] **Step 4: Add Cloudflare and SSH sidecars to Platform Compose**

Add these services to `systems/platform/compose.yml`:

```yaml
  ai-cloudflare-access:
    image: "cloudflare/cloudflared:2026.6.1@sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283"
    user: "${PLATFORM_UID}:${PLATFORM_GID}"
    restart: unless-stopped
    command:
      - access
      - tcp
      - --hostname
      - "${AI_SERVER_HOSTNAME:-ssh-ai.ebruar.my.id}"
      - --url
      - 0.0.0.0:2222
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    read_only: true
    tmpfs: ["/tmp:size=32m"]
    volumes:
      - "${AI_SERVER_CLOUDFLARE_ACCESS_DIR}:/home/nonroot/.cloudflared"
    pids_limit: 64
    mem_limit: 128m
    healthcheck:
      test: ["CMD", "cloudflared", "--version"]
      interval: 30s
      timeout: 3s
      retries: 3

  ai-plane-tunnel:
    build:
      context: tunnel
    restart: unless-stopped
    depends_on:
      ai-cloudflare-access: { condition: service_healthy }
    environment:
      AI_SERVER_SSH_USER: ${AI_SERVER_SSH_USER}
      AI_SERVER_HOSTNAME: ${AI_SERVER_HOSTNAME:-ssh-ai.ebruar.my.id}
    command:
      - -L
      - 0.0.0.0:19621:127.0.0.1:9621
      - -L
      - 0.0.0.0:11434:127.0.0.1:11434
    volumes:
      - "${AI_SERVER_IDENTITY_FILE}:/run/ai-server/identity:ro"
      - "${AI_SERVER_KNOWN_HOSTS_FILE}:/run/ai-server/known_hosts:ro"
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    read_only: true
    tmpfs: ["/tmp:size=16m"]
    pids_limit: 64
    mem_limit: 128m
    healthcheck:
      test: ["CMD", "nc", "-z", "127.0.0.1", "19621"]
      interval: 10s
      timeout: 3s
      retries: 12
```

The Dockerfile entrypoint owns the fixed SSH policy, while the Compose `command`
supplies the only permitted forward arguments through `"$@"`; the static
deployment gate verifies both layers together.

Add to both `platform-web` and `platform-knowledge-worker`:

```yaml
    depends_on:
      ai-plane-tunnel: { condition: service_healthy }
    environment:
      LIGHTRAG_ADAPTER_URL: http://ai-plane-tunnel:19621
      OLLAMA_BASE_URL: http://ai-plane-tunnel:11434
      LIGHTRAG_SERVICE_TOKEN: ${LIGHTRAG_SERVICE_TOKEN}
      LIGHTRAG_SIGNING_SECRET: ${LIGHTRAG_SIGNING_SECRET}
      LIGHTRAG_WORKSPACE_SECRET: ${LIGHTRAG_WORKSPACE_SECRET}
```

Do not add these variables to `platform-mcp-runtime`; MCP cannot access LightRAG. In `compose.dev.yml`, point development at `http://127.0.0.1:19621` only when the developer explicitly starts the sidecars.

- [ ] **Step 5: Add strict connection environment values**

Add to `systems/platform/.env.example`:

```dotenv
AI_SERVER_HOSTNAME=ssh-ai.ebruar.my.id
AI_SERVER_SSH_USER=faishal
AI_SERVER_IDENTITY_FILE=/absolute/path/to/home/.ssh/ai_server
AI_SERVER_KNOWN_HOSTS_FILE=/absolute/path/to/home/.ssh/known_hosts.ai-server
AI_SERVER_CLOUDFLARE_ACCESS_DIR=/absolute/path/to/gemastik-ai-plane/cloudflare-access
PLATFORM_UID=1000
PLATFORM_GID=1000
LIGHTRAG_ADAPTER_URL=http://ai-plane-tunnel:19621
LIGHTRAG_SERVICE_TOKEN=replace-with-at-least-32-random-characters
LIGHTRAG_SIGNING_SECRET=replace-with-base64-encoded-32-byte-key
LIGHTRAG_WORKSPACE_SECRET=replace-with-base64-encoded-32-byte-key
```

Validate both SSH file paths as absolute regular files and reject any adapter hostname other than `ai-plane-tunnel` in production.

- [ ] **Step 6: Render, scan, and test the connectivity topology**

Run:

```bash
node systems/platform/tests/tunnel-compose.test.mjs
docker compose --env-file systems/platform/.env.example -f systems/platform/compose.yml config --quiet
docker compose --env-file systems/platform/.env.example -f systems/platform/compose.yml config \
  | rg -n 'published:|host_ip:|11434|19621|9621|2222'
```

Expected: the test and render PASS; only existing Platform application ports are published. AI ports appear only as sidecar listeners/forward targets, never as host publications.

- [ ] **Step 7: Commit SSH-only connectivity**

```bash
git add systems/platform/tunnel systems/platform/tests/tunnel-compose.test.mjs systems/platform/compose.yml systems/platform/compose.dev.yml systems/platform/.env.example systems/platform/web/lib/env.ts
git commit -m "feat: add SSH-only AI plane tunnel"
```

---

### Task 14: Create the Encrypted Portable Connection Bundle

**Files:**
- Create: `scripts/ai-server-connection`
- Create: `scripts/tests/ai-server-connection.bats`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: an existing dedicated SSH identity, pinned Cloudflare image metadata, a strict host-key file, a signing identity, and an interactive GPG passphrase.
- Produces: the exact approved portable symmetric AES-256 archive and a user-home Cloudflare wrapper/SSH profile, without copying plaintext private-key material into a staging directory.

- [ ] **Step 1: Write failing bundle behavior tests**

Create `scripts/tests/ai-server-connection.bats`:

```bash
#!/usr/bin/env bats

setup() {
  export TEST_ROOT="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TEST_ROOT/home/.ssh" "$TEST_ROOT/bin"
  local real_ssh_keygen
  real_ssh_keygen="$(command -v ssh-keygen)"
  "$real_ssh_keygen" -q -t ed25519 -N '' -C ai-test \
    -f "$TEST_ROOT/home/.ssh/ai_server"
  printf 'ssh-ai.ebruar.my.id %s\n' \
    "$(awk '{print $1 " " $2}' "$TEST_ROOT/home/.ssh/ai_server.pub")" \
    > "$TEST_ROOT/known_hosts"
  printf 'gemastik-ai-connection %s\n' \
    "$(cat "$TEST_ROOT/home/.ssh/ai_server.pub")" \
    > "$TEST_ROOT/allowed_signers"
  cat > "$TEST_ROOT/bin/gpg" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ " $* " != *" --batch "* ]]
[[ " $* " != *" --passphrase "* ]]
if [[ " $* " == *" --symmetric "* ]]; then
  [[ " $* " == *" --cipher-algo AES256 "* ]]
  while (($#)); do
    if [[ "$1" == "--output" ]]; then shift; output="$1"; fi
    shift
  done
  test -n "${output:-}"
  cat > "$output"
  exit
fi
if [[ " $* " == *" --decrypt "* ]]; then
  input="${!#}"
  cat "$input"
  exit
fi
exit 64
EOF
  chmod 755 "$TEST_ROOT/bin/gpg"
  export HOME="$TEST_ROOT/home"
  export PATH="$TEST_ROOT/bin:$PATH"
}

@test "export requires an interactive passphrase and leaves no staged identity" {
  run "$BATS_TEST_DIRNAME/../ai-server-connection" export \
    --hostname ssh-ai.ebruar.my.id --user faishal \
    --identity "$HOME/.ssh/ai_server" \
    --known-hosts "$TEST_ROOT/known_hosts" \
    --signing-key "$HOME/.ssh/ai_server" \
    --output "$TEST_ROOT/connection.tar.gpg"
  [ "$status" -eq 0 ]
  [ -f "$TEST_ROOT/connection.tar.gpg" ]
  ! find "$TEST_ROOT" -path '*/stage/identity' -print -quit | grep -q .
}

@test "verify rejects a changed Cloudflare digest or manifest member" {
  "$BATS_TEST_DIRNAME/../ai-server-connection" export \
    --hostname ssh-ai.ebruar.my.id --user faishal \
    --identity "$HOME/.ssh/ai_server" \
    --known-hosts "$TEST_ROOT/known_hosts" \
    --signing-key "$HOME/.ssh/ai_server" \
    --output "$TEST_ROOT/valid.tar.gpg"
  mkdir "$TEST_ROOT/tampered"
  tar -xf "$TEST_ROOT/valid.tar.gpg" -C "$TEST_ROOT/tampered"
  sed -i 's/6d91c121/00000000/' "$TEST_ROOT/tampered/cloudflare-image.json"
  tar -cf "$TEST_ROOT/tampered.tar.gpg" -C "$TEST_ROOT/tampered" \
    identity identity.pub known_hosts ssh_config.template cloudflare-image.json \
    cloudflared-ssh-proxy.sh manifest.sha256 manifest.sig README.md
  run "$BATS_TEST_DIRNAME/../ai-server-connection" verify \
    --bundle "$TEST_ROOT/tampered.tar.gpg" \
    --allowed-signers "$TEST_ROOT/allowed_signers"
  [ "$status" -ne 0 ]
}
```

The suite uses real disposable Ed25519 signing keys and real tar validation. Only
GPG is replaced: the fake refuses `--batch` and passphrase arguments, requires
`--symmetric --cipher-algo AES256`, and copies test payloads without encryption.
Step 5 exercises the real interactive GPG path.

- [ ] **Step 2: Run the bundle tests and verify RED**

Run:

```bash
bats scripts/tests/ai-server-connection.bats
```

Expected: FAIL because `scripts/ai-server-connection` does not exist.

- [ ] **Step 3: Implement export without a plaintext private-key staging copy**

Create executable `scripts/ai-server-connection` with strict option parsing and these constants:

```bash
#!/usr/bin/env bash
set -euo pipefail
umask 077

CLOUDFLARED_IMAGE='cloudflare/cloudflared:2026.6.1'
CLOUDFLARED_DIGEST='sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283'

die() { printf '%s\n' "$*" >&2; exit 64; }
require_file() { [[ -f "$1" ]] || die "required file missing"; }
```

For `export`, validate the hostname/user with closed character classes, require
the identity basename to match `^[A-Za-z0-9._-]+$`, require its mode to be no
broader than `0600`, refuse an existing/symlink output, confirm
`ssh-keygen -y -f "$identity"` matches `identity.pub`, require a non-empty
strict `known_hosts`, then create an opaque temporary directory using
`mktemp -d`. Stage only public/configuration material:

```bash
stage="$(mktemp -d)"
trap 'chmod -R u+w "$stage" 2>/dev/null || true; rm -rf -- "$stage"' EXIT
install -m 600 "$known_hosts" "$stage/known_hosts"
install -m 644 "${identity}.pub" "$stage/identity.pub"
cat > "$stage/ssh_config.template" <<EOF
Host ai-server
  HostName $hostname
  Port 22
  User $ssh_user
  IdentityFile __IDENTITY_PATH__
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  UserKnownHostsFile __KNOWN_HOSTS_PATH__
  ProxyCommand __CLOUDFLARED_WRAPPER__ %h
EOF
cat > "$stage/cloudflare-image.json" <<EOF
{"image":"$CLOUDFLARED_IMAGE","digest":"$CLOUDFLARED_DIGEST"}
EOF
cat > "$stage/cloudflared-ssh-proxy.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec docker run --rm -i --pull=never --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges:true \
  --user "$(id -u):$(id -g)" \
  -e HOME=/home/cloudflared \
  -v "$root/cloudflare-access:/home/cloudflared/.cloudflared" \
  "cloudflare/cloudflared:2026.6.1@sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283" \
  access ssh --hostname "$1"
EOF
chmod 755 "$stage/cloudflared-ssh-proxy.sh"
cat > "$stage/README.md" <<'EOF'
Import with scripts/ai-server-connection import. The command verifies every
member, installs only user-owned files, and checks `ssh ai-server true`.
EOF
```

Build `manifest.sha256` from the source identity plus staged members, with archive-relative names:

```bash
identity_sum="$(sha256sum "$identity" | cut -d' ' -f1)"
printf '%s  identity\n' "$identity_sum" > "$stage/manifest.sha256"
(
  cd "$stage"
  sha256sum \
    ssh_config.template known_hosts identity.pub cloudflare-image.json \
    cloudflared-ssh-proxy.sh README.md
) >> "$stage/manifest.sha256"
ssh-keygen -Y sign -f "$signing_key" -n gemastik-ai-connection "$stage/manifest.sha256"
mv "$stage/manifest.sha256.sig" "$stage/manifest.sig"
```

Stream the private key directly from its existing location into tar and then GPG:

```bash
identity_dir="$(dirname "$identity")"
identity_name="$(basename "$identity")"
tar \
  -C "$identity_dir" --transform="s#^${identity_name}\$#identity#" "$identity_name" \
  -C "$stage" \
    ssh_config.template known_hosts identity.pub cloudflare-image.json \
    cloudflared-ssh-proxy.sh manifest.sha256 manifest.sig README.md \
  | gpg --symmetric --cipher-algo AES256 --output "$output"
```

Do not use `--batch`, `--pinentry-mode loopback`, a passphrase argument, environment passphrase, or a passphrase file. GPG’s interactive prompt is the only supported export/import path.

- [ ] **Step 4: Implement verified import and inspection**

For `verify`/`import`, create `$HOME/gemastik-ai-plane/state` at `0700`, decrypt to `mktemp -d "$HOME/gemastik-ai-plane/state/connection-import.XXXXXX"`, and trap removal of the complete plaintext directory. Reject absolute paths, `..`, links, devices, unexpected members, duplicate members, oversized members, or modes broader than expected before extraction. Require exactly:

```text
identity
identity.pub
known_hosts
ssh_config.template
cloudflare-image.json
cloudflared-ssh-proxy.sh
manifest.sha256
manifest.sig
README.md
```

Then run:

```bash
ssh-keygen -Y verify \
  -f "$allowed_signers" \
  -I gemastik-ai-connection \
  -n gemastik-ai-connection \
  -s "$extract/manifest.sig" \
  < "$extract/manifest.sha256"
(cd "$extract" && sha256sum --check manifest.sha256)
jq -e \
  --arg image "$CLOUDFLARED_IMAGE" \
  --arg digest "$CLOUDFLARED_DIGEST" \
  '.image == $image and .digest == $digest' \
  "$extract/cloudflare-image.json"
test "$(awk '{print $1 " " $2}' "$extract/identity.pub")" = \
  "$(ssh-keygen -y -f "$extract/identity" | awk '{print $1 " " $2}')"
```

For `import`, require Docker and GPG, then:

1. Pull `"$CLOUDFLARED_IMAGE@$CLOUDFLARED_DIGEST"` and compare the resolved RepoDigest exactly.
2. Install `identity`/`identity.pub` as `~/.ssh/ai_server`/`ai_server.pub` (`0600`/`0644`) and `known_hosts` as `~/.ssh/known_hosts.ai-server` (`0600`).
3. Install the wrapper at `$HOME/gemastik-ai-plane/bin/cloudflared-ssh-proxy` (`0700`) and create `$HOME/gemastik-ai-plane/cloudflare-access` (`0700`).
4. Render the three absolute placeholders in `ssh_config.template` and install it as `~/.ssh/config.d/ai-server.conf` (`0600`), adding one `Include ~/.ssh/config.d/*` line to the user’s SSH config if absent.
5. If Access requires authentication, run the same pinned, hardened Docker invocation with `access login --hostname ssh-ai.ebruar.my.id` so session state remains under the user-owned mount.
6. Run `ssh -F "$HOME/.ssh/config" -o BatchMode=yes ai-server true`.

An existing identity, host alias, known-host file, or wrapper is a conflict. Refuse it unless `--replace` is explicit; `--replace` first streams the conflicting files into a separate interactively encrypted AES-256 backup. Never silently overwrite. Print only installed paths and public fingerprints.

- [ ] **Step 5: Verify with real GPG and a disposable key**

Run interactively:

```bash
scripts/ai-server-connection export \
  --hostname ssh-ai.ebruar.my.id \
  --user faishal \
  --identity "$HOME/.ssh/ai_server" \
  --known-hosts "$AI_SERVER_KNOWN_HOSTS" \
  --signing-key "$HOME/.ssh/ai_server" \
  --output /tmp/gemastik-ai-server-connection.tar.gpg
scripts/ai-server-connection verify \
  --bundle /tmp/gemastik-ai-server-connection.tar.gpg \
  --allowed-signers "$AI_SERVER_ALLOWED_SIGNERS"
```

Expected: GPG prompts interactively, signature/checksums/digest verify, and inspection of the filesystem finds no additional plaintext private-key copy outside the explicit verify temp lifetime.

- [ ] **Step 6: Ignore connection material and commit**

Add to `.gitignore`:

```gitignore
*.tar.gpg
.secrets/ai-server/
systems/platform/connection/
ai-server-connection*.decrypted/
```

Run:

```bash
bats scripts/tests/ai-server-connection.bats
git add scripts/ai-server-connection scripts/tests/ai-server-connection.bats .gitignore
git commit -m "feat: add encrypted AI server connection bundle"
```

Expected: all Bats tests PASS, including traversal, symlink, duplicate, signature, digest, permission, and non-interactive-passphrase rejection cases.

---

### Task 15: Build Atomic User-Home Release Tooling

**Files:**
- Create: `scripts/ai-plane-release`
- Create: `systems/ai-plane/release/remote-release.sh`
- Create: `systems/ai-plane/release/verify-release.sh`
- Create: `systems/ai-plane/release/sign-ready.py`
- Create: `systems/ai-plane/tests/release/test_release_scripts.bats`
- Modify: `systems/ai-plane/.env.example`

**Interfaces:**
- Consumes: a committed repository state, the imported `ai-server` SSH alias, signed model/image manifests, and existing secrets in `~/gemastik-ai-plane/config/ai-plane.env`.
- Produces: `deploy`, `status`, `logs`, `verify`, and `stop`; immutable releases under `~/gemastik-ai-plane/releases`; release manifests; and an atomic `current` symlink switch only after full verification.

- [ ] **Step 1: Write failing release-scope and atomicity tests**

Create `systems/ai-plane/tests/release/test_release_scripts.bats`:

```bash
#!/usr/bin/env bats

@test "archive contains only the AI plane and adapter contract" {
  run "$BATS_TEST_DIRNAME/../../../../scripts/ai-plane-release" package --output "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  run tar -tf "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  [[ "$output" == *"systems/ai-plane/"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]
  [[ "$output" != *"systems/platform/web/"* ]]
  ! grep -Eq '(^|/)\.env$' <<<"$output"
}

@test "remote release never switches current when verification fails" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export AI_PLANE_TEST_VERIFY_EXIT=1
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -ne 0 ]
  [ ! -L "$AI_PLANE_TEST_ROOT/current" ]
}
```

- [ ] **Step 2: Run release tests and verify RED**

Run:

```bash
bats systems/ai-plane/tests/release/test_release_scripts.bats
```

Expected: FAIL because the release commands do not exist.

- [ ] **Step 3: Implement narrow reproducible packaging**

Create `scripts/ai-plane-release` with `package`, `deploy`, `status`, `logs`, `verify`, and `stop`. The `package` branch must require a clean tracked tree and use the committed state:

```bash
commit="$(git rev-parse --verify HEAD)"
test -z "$(git status --porcelain --untracked-files=no)" \
  || { echo "tracked worktree must be clean" >&2; exit 65; }
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
git archive --format=tar "$commit" \
  systems/ai-plane \
  contracts/lightrag-adapter-v1.openapi.yaml \
  contracts/fixtures/lightrag-adapter-v1 \
  | tar -xf - -C "$stage"
rm -f \
  "$stage/systems/ai-plane/compose.test.yml" \
  "$stage/systems/ai-plane/tests/fixtures/compose.env"
printf '%s\n' "$commit" > "$stage/RELEASE_COMMIT"
(
  cd "$stage"
  find systems/ai-plane contracts -type f -print0 \
    | sort -z \
    | xargs -0 sha256sum > RELEASE_MANIFEST.sha256
)
tar --sort=name --mtime="@$(git show -s --format=%ct "$commit")" \
  --owner=0 --group=0 --numeric-owner \
  -cf "$output" -C "$stage" .
```

`deploy` creates this archive, copies it with
`scp -F "$AI_SERVER_SSH_CONFIG"` to a randomized file under the remote user’s
home, and bootstraps even the first release by streaming the committed
`systems/ai-plane/release/remote-release.sh` over standard input:

```bash
ssh -F "$AI_SERVER_SSH_CONFIG" ai-server \
  bash -s -- deploy "$remote_archive" \
  < systems/ai-plane/release/remote-release.sh
```

The remote script installs its verified copy under the release and
`$HOME/gemastik-ai-plane/bin` before returning success. A trap removes the
remote upload. Other commands invoke the installed script with one fixed
subcommand and never run arbitrary caller-provided text.

- [ ] **Step 4: Implement preflight, migration, verification, and atomic switch**

In `remote-release.sh`, resolve:

```bash
root="${AI_PLANE_TEST_ROOT:-$HOME/gemastik-ai-plane}"
releases="$root/releases"
config="$root/config"
data="$root/data"
backups="$root/backups"
logs="$root/logs"
state="$root/state"
current="$root/current"
```

Reject a root equal to `/`, `$HOME`, or without basename `gemastik-ai-plane`. For `deploy`:

Create only these user-owned paths (no `/opt`, `/etc`, systemd, users, or host configuration):

```text
releases/  config/  data/postgres/  data/lightrag/  data/mineru/
data/mineru/models/  data/reranker/models/bge-reranker-v2-m3/
backups/  logs/  state/  bin/  cloudflare-access/  tools/
```

After creating `state/`, take
`flock -n "$state/release.lock"` on a held file descriptor for every mutating
subcommand. Concurrent deploy/stop operations fail safely before touching
Compose or `current`.

1. Read `RELEASE_COMMIT` from the archive without extracting other members.
2. Require a 40-character lowercase Git SHA and create `releases/$commit` with mode `0700`.
3. Extract with `--no-same-owner --no-same-permissions`, verify `RELEASE_MANIFEST.sha256`, and reject members outside the approved roots.
4. Require at least 40 GiB free, Docker `29.6.1`, Compose `5.2`, NVIDIA Container Toolkit `1.19.1`, and Ollama `0.21`.
5. Verify local Ollama has `gemma4:31b`, `qwen3:8b`, and `bge-m3`; explicitly reject `qwen3:32b` in the serving profile without removing it from the host.
6. Verify signed MinerU/reranker model manifests and all resolved image digests.
7. Export `AI_PLANE_HOME="$root"`,
   `AI_PLANE_ENV_FILE="$config/ai-plane.env"`,
   `AI_PLANE_RELEASE_SHA="$commit"`, `AI_PLANE_UID="$(id -u)"`, and
   `AI_PLANE_GID="$(id -g)"`; Compose bind-mounts only approved user-home
   paths by absolute path.
8. Build all images, then start only PostgreSQL, MinerU, and the reranker and wait
   for their health checks. This ordering supports a first deployment with no
   pre-existing database container.
9. Run SQL migrations in filename order through the healthy PostgreSQL container
   under an advisory lock.
10. Start the adapter and backup service, then wait for the exact five-service
    Compose project.
11. Run `verify-release.sh`.
12. Write `release-manifest.json`.
13. Atomically replace `current` only now.

The switch is:

```bash
next_link="$root/.current.$commit"
ln -s "releases/$commit" "$next_link"
mv -Tf "$next_link" "$current"
```

If any step before it fails, retain candidate logs, bring down the failed candidate without `-v`, and—if `current` existed—immediately restart and re-verify the previous release before returning failure. Keep the `current` link untouched. Never run `docker compose down -v`.

The release manifest contains:

```json
{
  "commit": "40-character source commit",
  "lightragCommit": "950161873b5b6f133cc9c2913a0fd0e61120c207",
  "contractVersion": "1",
  "schemaVersion": 1,
  "pipelineHash": "64-character runtime hash",
  "embeddingFingerprint": "64-character model digest fingerprint",
  "images": {},
  "models": {},
  "deployedAt": "UTC ISO-8601",
  "verification": "passed"
}
```

The script populates every value from verified runtime output; literal descriptive strings above are schema documentation, not emitted defaults.

- [ ] **Step 5: Implement the full release gate**

Create `verify-release.sh` to fail unless all of these pass:

```bash
docker compose -p faishal-gemastik-ai-plane ps --format json
curl --fail --silent --show-error http://127.0.0.1:9621/health
curl --fail --silent --show-error \
  -H "Authorization: Bearer $AI_PLANE_SERVICE_TOKEN" \
  -H "X-Gemastik-Timestamp: $timestamp" \
  -H "X-Gemastik-Nonce: $nonce" \
  -H "X-Gemastik-Correlation-Id: $correlation" \
  -H "X-Gemastik-Workspace-Key: $smoke_workspace" \
  -H "X-Gemastik-Signature: $signature" \
  "http://127.0.0.1:9621/ready"
```

Create `systems/ai-plane/release/sign-ready.py` as the tiny canonical helper:

```python
import base64
import hashlib
import hmac
import os
import sys

if len(sys.argv) != 6:
    raise SystemExit("usage: sign-ready.py TIMESTAMP NONCE CORRELATION WORKSPACE PATH")
timestamp, nonce, correlation, workspace, path = sys.argv[1:]
secret = base64.b64decode(os.environ["AI_PLANE_SIGNING_SECRET"], validate=True)
if len(secret) != 32:
    raise SystemExit("invalid signing secret")
canonical = "\n".join([
    "GET", path, hashlib.sha256(b"").hexdigest(), timestamp, nonce,
    correlation, workspace, "", "1",
])
print("v1=" + hmac.new(secret, canonical.encode(), hashlib.sha256).hexdigest())
```

`verify-release.sh` reads the service token/signing key only from the
mode-`0600` release env file, exports them for this helper without echoing, and
unsets them immediately after the signed request. Then verify:

- four PostgreSQL storage classes and AGE/pgvector smoke queries;
- exact LightRAG commit, pipeline hash, embedding fingerprint, 1024 dimensions, no prefix, role models, `mix`, and reranker;
- MinerU local text/image/table/formula fixture;
- two opaque workspaces with no cross-result;
- one references-first streamed query;
- insert/status/delete lifecycle;
- latest backup age and a restore drill marker;
- only `127.0.0.1:9621` published by the AI Compose project;
- adapter logs contain none of the forbidden identifier/content patterns.

If host Ollama is not listening on all interfaces, `verify` prints the detected listener and the required operator-owned configuration condition, then exits nonzero. It must never run `systemctl`, edit an Ollama service override, change firewall rules, remove `qwen3:32b`, or mutate any host/system configuration.

- [ ] **Step 6: Run release tests and a disposable-home deployment**

Run:

```bash
bats systems/ai-plane/tests/release/test_release_scripts.bats
AI_PLANE_TEST_ROOT=/tmp/gemastik-ai-plane-release-home/gemastik-ai-plane \
  systems/ai-plane/release/remote-release.sh deploy /tmp/lightrag-ai-plane-release.tar
readlink /tmp/gemastik-ai-plane-release-home/gemastik-ai-plane/current
```

Expected: tests PASS; the disposable deployment’s `current` points to the verified commit. Repeat with forced verification failure and confirm the link remains on the prior commit.

- [ ] **Step 7: Commit atomic deployment tooling**

```bash
git add scripts/ai-plane-release systems/ai-plane/release systems/ai-plane/tests/release systems/ai-plane/.env.example
git commit -m "feat: add atomic AI plane releases"
```

---

### Task 16: Prove Quality, Isolation, Capacity, Failure Recovery, and Operations

**Files:**
- Create: `docs/quality/lightrag-golden-evaluation.jsonl`
- Create: `systems/ai-plane/tests/acceptance/conftest.py`
- Create: `systems/ai-plane/tests/acceptance/test_golden_quality.py`
- Create: `systems/ai-plane/tests/acceptance/test_workspace_isolation.py`
- Create: `systems/ai-plane/tests/acceptance/test_multimodal.py`
- Create: `systems/ai-plane/tests/load/query-load.js`
- Create: `systems/platform/web/tests/load/lightrag-query-load.js`
- Create: `systems/ai-plane/tests/failure/test_dependency_failures.py`
- Create: `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`
- Create: `docs/operations/lightrag-ai-plane.md`
- Create: `scripts/verify-lightrag-cutover.mjs`
- Modify: `systems/platform/web/scripts/verify-mvp.mjs`

**Interfaces:**
- Consumes: a release-candidate stack, versioned fixtures, safe expected facts/citations, and controlled dependency faults.
- Produces: objective ≥90% retrieval recall, ≥90% answer accuracy, zero cross-workspace leakage, p95 ≤20 seconds at five concurrent queries, multimodal evidence, recovery evidence, alert/runbook coverage, and a machine-readable cutover gate.

- [ ] **Step 1: Author the versioned 100-case golden set before tuning**

Create `docs/quality/lightrag-golden-evaluation.jsonl` with 100 reviewed cases and this strict record shape:

```json
{"id":"policy-text-001","category":"text_fact","workspaceFixture":"institution-a-agent-a","query":"Berapa lama batas layanan contoh?","requiredDocumentKeys":["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"requiredFacts":["30 hari"],"forbiddenFacts":[],"answerJudge":"contains_all_required_facts"}
```

Use this fixed distribution:

- 35 exact/semantic text facts;
- 20 cross-page or cross-section relationships;
- 15 multimodal PDF image/table/formula facts;
- 10 Indonesian paraphrase/acronym cases;
- 10 no-evidence cases;
- 5 cross-workspace adversarial cases;
- 5 prompt-injection/reference-tampering cases.

Every expected document key is a test-only opaque key. Every case has a human-reviewed source fixture and deterministic judge; do not use another generative model as the sole accuracy judge. Commit the set before running tuning so later changes are visible in review.

- [ ] **Step 2: Implement quality and isolation assertions**

Create `systems/ai-plane/tests/acceptance/conftest.py` with session fixtures that:

- load exactly 100 non-empty JSONL records from
  `docs/quality/lightrag-golden-evaluation.jsonl`, reject duplicate IDs or a
  distribution different from Step 1, and expose them as `golden_cases`;
- create test-only opaque workspaces/documents through the signed adapter
  contract, wait for `processed`, and expose an `adapter.query(workspace,
  query)` harness that returns fully parsed NDJSON events;
- register finalizers that delete every inserted document and require
  `deleted`; fixture setup fails if it is pointed at a non-test release or if
  the expected pipeline/model fingerprint differs.

Create `test_golden_quality.py` with:

```python
def test_golden_retrieval_and_answers(adapter, golden_cases):
    retrieval_hits = 0
    answer_hits = 0
    scored = [case for case in golden_cases if case["category"] != "no_evidence"]
    for case in golden_cases:
        events = adapter.query(case["workspaceFixture"], case["query"])
        references = events[0]["references"]
        text = "".join(event["delta"] for event in events if event["type"] == "token")
        if case["category"] == "no_evidence":
            assert references == []
            assert events[-1]["finishReason"] == "no_evidence"
            continue
        returned = {reference["documentKey"] for reference in references}
        retrieval_hits += int(set(case["requiredDocumentKeys"]).issubset(returned))
        facts_ok = all(fact.casefold() in text.casefold() for fact in case["requiredFacts"])
        forbidden_ok = all(fact.casefold() not in text.casefold() for fact in case["forbiddenFacts"])
        answer_hits += int(facts_ok and forbidden_ok)
    assert retrieval_hits / len(scored) >= 0.90
    assert answer_hits / len(scored) >= 0.90
```

Create `test_workspace_isolation.py` to ingest distinctive canaries into at least:

- two institutions with one agent each;
- one institution with two agents;
- two successive revisions of one source.

Query every workspace for every other canary and require zero foreign keys, zero foreign text, and zero raw identifiers. Include forged header/workspace combinations, valid signatures for the wrong workspace, replayed nonces, reused idempotency keys with changed bodies, and one invalid reference mixed with valid references; every case must reject the whole operation.

- [ ] **Step 3: Implement multimodal and five-query load gates**

Create `test_multimodal.py` using a redistributable PDF fixture containing normal text, a labeled diagram, a table, and a formula. Require all four facts to appear in references/answers and confirm the persisted parser profile is MinerU `iteP`.

Create `systems/ai-plane/tests/load/query-load.js`:

```js
import http from "k6/http";
import { check } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";

export const options = {
  scenarios: {
    five_queries: {
      executor: "constant-vus",
      vus: 5,
      duration: "5m",
      gracefulStop: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate==0"],
    http_req_duration: ["p(95)<=20000"],
  },
};

function uuid() {
  const hex = crypto.sha256(`${Date.now()}:${__VU}:${__ITER}:${Math.random()}`, "hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function signedQueryRequest(workspaceKey, query) {
  const path = `/v1/workspaces/${workspaceKey}/query/stream`;
  const body = JSON.stringify({ query });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = uuid();
  const correlation = uuid();
  const canonical = [
    "POST", path, crypto.sha256(body, "hex"), timestamp, nonce,
    correlation, workspaceKey, "", "1",
  ].join("\n");
  const signature = crypto.hmac(
    "sha256",
    encoding.b64decode(__ENV.LIGHTRAG_SIGNING_SECRET, "rawstd"),
    canonical,
    "hex",
  );
  return {
    url: `${__ENV.ADAPTER_URL}${path}`,
    body,
    headers: {
      Authorization: `Bearer ${__ENV.LIGHTRAG_SERVICE_TOKEN}`,
      "Content-Type": "application/json",
      "X-Gemastik-Timestamp": timestamp,
      "X-Gemastik-Nonce": nonce,
      "X-Gemastik-Correlation-Id": correlation,
      "X-Gemastik-Workspace-Key": workspaceKey,
      "X-Gemastik-Signature": `v1=${signature}`,
    },
  };
}

export default function () {
  const request = signedQueryRequest(__ENV.WORKSPACE_KEY, "Apa aturan layanan contoh?");
  const response = http.post(request.url, request.body, { headers: request.headers, timeout: "21s" });
  check(response, {
    "references first": (r) => r.body.split("\n")[0].includes('"type":"references"'),
    "done last": (r) => r.body.trimEnd().split("\n").at(-1).includes('"type":"done"'),
  });
}
```

Bundle the canonical signature helper into the k6 script without secrets in source. Run one additional six-query burst and require one bounded `429 OVERLOADED` with `Retry-After`, no OOM, and no unbounded queue. Run simultaneous ingestion and confirm queries take priority while ingestion receives a retryable admission response.

Create `systems/platform/web/tests/load/lightrag-query-load.js` with the same
five-VU/five-minute profile against five pre-created test conversations on the
public Gov-Agent endpoint. It must validate the complete NDJSON event order,
time to first token, terminal `done`, and safe citations, and require end-to-end
`http_req_duration p(95)<=20000`. Use only synthetic test identities and
short-lived test credentials supplied at runtime.

- [ ] **Step 4: Exercise dependency failure and recovery**

Create `test_dependency_failures.py` to stop/restart one dependency at a time:

- Ollama during query and ingestion;
- MinerU during PDF parsing;
- reranker during query;
- PostgreSQL during status/update;
- SSH tunnel between Platform and AI plane;
- adapter process during mutation replay;
- backup target during scheduled backup.

For each fault, assert the stable safe error/retry class, no partial serving transition, no raw exception content, bounded worker retry, readiness `not_ready`, and eventual recovery after the dependency returns. For revised documents, query while the new insertion fails and prove the old revision continues serving. For source deletion, prove `pending_deactivation` continues serving until delete confirmation.

- [ ] **Step 5: Run the end-to-end Gov-Agent acceptance boundary**

Create `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts` to drive the public conversation API and assert:

- an informational question yields `session`, `answering`, citations, live tokens, `completed`, then `done`;
- citations map to safe Platform metadata and never display document/workspace keys;
- first token arrives before the adapter’s final token;
- information calls LightRAG once;
- no-evidence gives the configured safe fallback and no invented citation;
- NIK submitted in an informational sentence is redacted and vaulted before the AI call;
- ticket status, NIK status, submission, consent, field collection, confirmation, and MCP execution call zero LightRAG operations;
- replay/version-conflict/mutation-unknown behavior remains unchanged.

- [ ] **Step 6: Document telemetry, alerts, backup, and host boundaries**

Create `docs/operations/lightrag-ai-plane.md` with:

- the independent data/control plane diagram and exact ownership boundary;
- supported Docker/Compose/NVIDIA/Ollama versions and 40 GiB deployment floor;
- how an operator verifies `ss -ltnp | rg ':11434'` and the required all-interface Ollama condition, explicitly stating automation does not modify the service/firewall;
- deployment, verify, status, safe logs, stop, rollback, tunnel renewal, connection-bundle import, backup, restore, and disaster-recovery commands;
- pipeline/model/embedding immutability and the migration procedure for any future change;
- data retention and removal of temporary upload/parser artifacts;
- redacted logging fields: correlation ID, operation, outcome, latency, safe error code, queue depth, cache size, dependency state;
- alerts:
  - adapter or tunnel unavailable for 60 seconds;
  - query p95 >15 seconds warning or >20 seconds critical;
  - any scope-mismatch/non-empty foreign-reference count;
  - nonce replay spike or signature failure spike;
  - ingestion retry exhaustion;
  - deletion pending over 30 minutes;
  - workspace cache at bound with sustained churn;
  - PostgreSQL connections >80%, disk >80%, or backup older than 2 hours;
  - Ollama/MinerU/reranker unhealthy or model digest drift;
  - pipeline/embedding fingerprint mismatch;
- exact triage and recovery commands for every alert, without printing secrets or document content.

Telemetry is emitted as bounded structured JSON to stdout and summarized in signed `/ready`; the approved route list stays unchanged. Infrastructure collects container logs/health rather than adding an unauthenticated metrics port.

- [ ] **Step 7: Implement a machine-enforced cutover verifier**

Create `scripts/verify-lightrag-cutover.mjs` to fail on:

```js
const forbiddenPaths = [
  "systems/platform/web/lib/llamaindex/config.ts",
  "systems/platform/web/lib/llamaindex/ingestion.ts",
  "systems/platform/web/lib/llamaindex/model.ts",
  "systems/platform/web/lib/llamaindex/retrieval.ts",
  "systems/platform/web/lib/llamaindex/vector-store.ts",
  "systems/platform/web/scripts/reindex-llamaindex.ts",
];
const forbiddenDependencies = [
  "llamaindex", "@llamaindex/ollama", "@llamaindex/supabase",
];
const forbiddenPatterns = [
  /knowledge_ingestion_batches/,
  /llamaindex_nodes/,
  /match_documents/,
  /OLLAMA_EMBEDDING_MODEL/,
  /nomic-embed-text/,
];
```

Allow `@llamaindex/workflow`, `@llamaindex/workflow-core`, and
`@llamaindex/core` only in the retained deterministic Gov-Agent workflow/tools.
Apply `forbiddenPatterns` only to deployable runtime/configuration paths:
`systems/platform/web/app`, `systems/platform/web/lib`,
`systems/platform/web/worker`, `systems/platform/*.yml`,
`systems/platform/.env.example`, and `systems/platform/web/package.json`.
Historical/final migrations, tests, documentation, lockfiles, and the verifier
source itself are not runtime-pattern inputs; the verifier separately checks
the post-cutover database catalog to prove that the historical objects are
absent. This explicit scope prevents the rule definitions and destructive
migration from matching themselves. Parse the Platform and AI Compose files to
assert AI-side ports, sidecar pins, service counts, tunnel destinations, and
project names. Scan git-tracked files for PEM private keys, bearer values,
base64 secrets, NIK fixtures outside explicitly synthetic test fixtures, raw
document logs, and connection archives.

Add this verifier and the new acceptance command to `verify-mvp.mjs`.

- [ ] **Step 8: Run the full acceptance gate and record evidence**

Run:

```bash
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests/acceptance systems/ai-plane/tests/failure -q
k6 run systems/ai-plane/tests/load/query-load.js
k6 run systems/platform/web/tests/load/lightrag-query-load.js
npm run test:acceptance --workspace @gemastik/platform-web -- tests/acceptance/lightrag-gov-agent.test.ts
node scripts/verify-lightrag-cutover.mjs
```

Expected: ≥90% retrieval recall, ≥90% answer accuracy, zero isolation violations, p95 ≤20 seconds at five concurrent queries, multimodal pass, every fault recovers, and the cutover verifier passes. Save non-sensitive aggregate results and release-manifest digest in the deployment change record.

- [ ] **Step 9: Commit acceptance and operations**

```bash
git add docs/quality docs/operations systems/ai-plane/tests systems/platform/web/tests/acceptance scripts/verify-lightrag-cutover.mjs systems/platform/web/scripts/verify-mvp.mjs
git commit -m "test: gate LightRAG production cutover"
```

---

### Task 17: Perform the Hard RAG Cutover and Remove Obsolete Storage

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260724190000_lightrag_hard_cutover.sql`
- Delete: `systems/platform/web/lib/llamaindex/config.ts`
- Delete: `systems/platform/web/lib/llamaindex/ingestion.ts`
- Delete: `systems/platform/web/lib/llamaindex/model.ts`
- Delete: `systems/platform/web/lib/llamaindex/retrieval.ts`
- Delete: `systems/platform/web/lib/llamaindex/vector-store.ts`
- Delete: `systems/platform/web/scripts/reindex-llamaindex.ts`
- Delete: `systems/platform/web/tests/unit/llamaindex-ingestion.test.ts`
- Delete: `systems/platform/web/tests/unit/llamaindex-model.test.ts`
- Delete: `systems/platform/web/tests/unit/llamaindex-retrieval.test.ts`
- Delete: `systems/platform/web/tests/acceptance/llamaindex-gov-agent.test.ts`
- Delete: `systems/platform/web/tests/integration/vector-retrieval.test.ts`
- Modify: `systems/platform/web/lib/ai/health.ts`
- Modify: `systems/platform/web/lib/ai/types.ts`
- Modify: `systems/platform/web/lib/gov-agent/tools.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `package-lock.json`
- Modify: `systems/platform/web/tests/unit/llamaindex-cutover.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-control-plane-migration.test.ts`
- Modify: `systems/platform/web/tests/integration/migration-contract.test.ts`

**Interfaces:**
- Consumes: a signed AI-plane release whose Task 16 acceptance evidence is green and a completed active-revision mapping audit.
- Produces: one LightRAG RAG path with no feature flag, dual write, fallback, obsolete vector table, obsolete batch table, or replaced RAG dependency; the LlamaIndex-derived deterministic workflow packages remain.

- [ ] **Step 1: Write the destructive migration and dead-code tests first**

Extend the migration contract test to require a final migration containing:

```ts
expect(sql).toContain("drop function if exists public.match_documents");
expect(sql).toContain("drop function if exists public.activate_knowledge_ingestion_batches");
expect(sql).toContain("drop table public.llamaindex_nodes");
expect(sql).toContain("drop table public.knowledge_ingestion_batches");
expect(sql).toContain("drop type public.knowledge_batch_status");
```

Extend `llamaindex-cutover.test.ts` to run the root verifier and require zero
forbidden path/dependency/pattern findings while confirming
`@llamaindex/workflow` remains:

```ts
const VERIFIER = resolve(
  __dirname,
  "../../../../../scripts/verify-lightrag-cutover.mjs",
);
```

Change its success assertion from `LLAMAINDEX_CUTOVER_OK` to
`LIGHTRAG_CUTOVER_OK`.

- [ ] **Step 2: Run the hard-cutover tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/lightrag-control-plane-migration.test.ts \
  tests/unit/llamaindex-cutover.test.ts
```

Expected: FAIL because old tables, files, and dependencies still exist.

- [ ] **Step 3: Add a fail-closed destructive migration**

Create `20260724190000_lightrag_hard_cutover.sql`:

```sql
do $$
declare
  missing_count bigint;
begin
  select count(*) into missing_count
  from (
    select distinct
      source.institution_id,
      source.id as source_id,
      source.active_revision_id,
      scope.agent_id
    from public.knowledge_sources source
    join public.agent_knowledge_scopes scope
      on scope.institution_id = source.institution_id
     and scope.source_id = source.id
    join public.agents agent
      on agent.id = scope.agent_id
     and agent.institution_id = scope.institution_id
    where source.is_active
      and source.serving_state in ('serving', 'pending_deactivation')
      and agent.active_version_id is not null
      and agent.status = 'published'
  ) target
  where not exists (
      select 1
      from public.lightrag_document_mappings mapping
      where mapping.institution_id = target.institution_id
        and mapping.agent_id = target.agent_id
        and mapping.source_id = target.source_id
        and mapping.revision_id = target.active_revision_id
        and mapping.state in ('serving', 'deleting')
    );
  if missing_count <> 0 then
    raise exception 'LIGHTRAG_CUTOVER_ACTIVE_MAPPING_GAP:%', missing_count;
  end if;
  if exists (
    select 1
    from public.knowledge_jobs
    where status in ('pending', 'processing')
  ) then
    raise exception 'LIGHTRAG_CUTOVER_JOBS_NOT_DRAINED';
  end if;
end;
$$;

drop function if exists public.match_documents(vector, integer, jsonb);
drop function if exists public.activate_knowledge_ingestion_batches(uuid, uuid[]);
drop table public.llamaindex_nodes;
drop function if exists public.set_llamaindex_node_batch();
drop table public.knowledge_ingestion_batches;
drop type public.knowledge_batch_status;
```

Apply it only during the scheduled hard cutover after the worker is drained and Task 16 evidence is attached. The migration deliberately has no `cascade`; an unexpected dependency aborts instead of deleting retained workflow state.

- [ ] **Step 4: Remove only replaced RAG code and dependencies**

Delete the five `lib/llamaindex` RAG files, reindex script, and their obsolete tests. In `package.json`:

- remove `reindex:llamaindex`;
- remove `llamaindex`, `@llamaindex/ollama`, and `@llamaindex/supabase`;
- retain `@llamaindex/workflow` and `@llamaindex/workflow-core`;
- add/pin `@llamaindex/core` `0.6.23`;
- change `lib/gov-agent/tools.ts` to import `tool` from the exact `@llamaindex/core/tools` export;
- replace the removed `lib/llamaindex/config.ts` dependency in
  `lib/ai/health.ts`, but retain health for both remaining AI consumers:
  probe Ollama through `OLLAMA_BASE_URL` for the configured conversational
  `OLLAMA_MODEL` (no retired embedding model), and call the signed LightRAG
  readiness client for the adapter/storage/model profile. Because health has no
  tenant context, derive the readiness-only workspace header with the normal
  `deriveWorkspaceKey` function and two reserved all-zero UUIDs; `/ready` must
  never instantiate or query that workspace. Update `ai/types.ts`
  so `healthy` requires both checks and exposes only safe model/dependency
  states. A tunnel, Ollama, or LightRAG failure stays distinguishable without
  exposing URLs, keys, or dependency payloads.

Run:

```bash
npm install --workspace @gemastik/platform-web
```

Update Supabase types after the cutover migration and replace vector/batch integration tests with mapping/RLS/lifecycle equivalents. Retain every conversation, workflow snapshot, vault, turn, event, MCP, status, and submission test.

- [ ] **Step 5: Execute the no-fallback cutover sequence**

In the maintenance window:

1. Stop new knowledge mutations and drain `platform-knowledge-worker`.
2. Query the active-source mapping gap; require `0`.
3. Query pending/processing knowledge jobs; require `0`.
4. Verify the candidate AI-plane release and backup.
5. Deploy the Platform build containing only the LightRAG information path and new worker.
6. Apply `20260724190000_lightrag_hard_cutover.sql`.
7. Start the worker and sidecars.
8. Run Task 16 acceptance plus public informational/status/submission smoke tests.
9. Observe query/error/isolation/deletion alerts for the defined release window.

There is no runtime flag, LlamaIndex fallback, dual read, or dual write. If a post-cutover RAG incident occurs, restore service by fixing/rolling back the independent AI-plane release while keeping the Platform contract; do not re-enable the removed RAG path. A database rollback requires restoring the pre-cutover Supabase backup and rolling back the entire Platform release as a coordinated recovery, not a live fallback.

- [ ] **Step 6: Run the complete repository gate**

Run:

```bash
npm test --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
/tmp/gemastik-ai-plane-plan/bin/ruff check systems/ai-plane
/tmp/gemastik-ai-plane-plan/bin/pytest systems/ai-plane/tests -q
node scripts/verify-lightrag-cutover.mjs
if git grep -n -E \
  'llamaindex_nodes|knowledge_ingestion_batches|match_documents|nomic-embed-text|OLLAMA_EMBEDDING_MODEL' \
  -- systems/platform/web/app systems/platform/web/lib systems/platform/web/worker \
     systems/platform/web/package.json systems/platform/compose.yml \
     systems/platform/compose.dev.yml systems/platform/.env.example; then
  echo "obsolete RAG runtime reference found" >&2
  exit 1
fi
```

Expected: every test/build/lint passes and the final grep has no matches. The retained workflow dependency names are permitted only in `package.json`, lockfile, `gov-agent/tools.ts`, and workflow implementation.

- [ ] **Step 7: Commit the hard cutover**

```bash
git add -A systems/platform/web package-lock.json scripts/verify-lightrag-cutover.mjs
git commit -m "refactor: complete LightRAG hard cutover"
```

---

## Specification Traceability

| Design requirement | Implemented and proved by |
|---|---|
| LightRAG-only informational RAG while preserving Gov-Agent workflow, consent, vault, MCP, status, and submission paths | Tasks 10, 11, 16, and 17 |
| Exact workspace HMAC isolation; no raw institution/agent scope at the adapter; signed, replay-resistant, idempotent internal API | Tasks 1, 3, 5, 8, 9, and 16 |
| Immutable LightRAG commit, role-specific Ollama models, `bge-m3`/1024, fixed `mix`, reranking, references, and local MinerU multimodal processing | Tasks 1, 4, 7, 8, 12, and 16 |
| Availability-first revision activation, pending deactivation, durable cleanup, and no database transaction across HTTP | Tasks 2, 7, 9, 10, and 16 |
| Five prioritized interactive queries, one multimodal ingestion, bounded cache/backpressure, and ≤20-second p95 | Tasks 6, 7, 8, and 16 |
| Exactly five independently released AI-plane services, localhost-only adapter port, user-home state, backup/restore, and no host mutation | Tasks 12, 15, and 16 |
| Cloudflare Access plus SSH-only Platform connectivity and encrypted portable connection bundle | Tasks 13, 14, and 16 |
| Privacy-safe logs, hardened uploads, tenant/citation fail-closed behavior, observability, and failure recovery | Tasks 5, 7, 8, 9, and 16 |
| One hard cutover with no dual serving, flag, or old RAG fallback; obsolete vector storage removed only after acceptance | Tasks 16 and 17 |

## Final Release Evidence Checklist

Before production approval, attach:

- [ ] Exact Platform Git commit and AI-plane release manifest.
- [ ] Exact LightRAG commit `950161873b5b6f133cc9c2913a0fd0e61120c207`.
- [ ] Resolved image and model digests, including the pinned Cloudflare digest.
- [ ] Supabase and AI-plane schema versions plus migration outputs.
- [ ] Active-source mapping-gap count `0` and undrained-job count `0`.
- [ ] ≥90% retrieval recall and ≥90% answer accuracy result.
- [ ] Zero cross-workspace isolation violations.
- [ ] Five-query p95 ≤20 seconds and bounded sixth-query result.
- [ ] Multimodal, revised-document, deletion, retry, backup/restore, and tunnel-recovery evidence.
- [ ] Port scan proving adapter is only `127.0.0.1:9621` on the AI server and no AI ports are published by Platform.
- [ ] Secret/private-key/log scan with zero findings.
- [ ] Gov-Agent status/submission/vault/MCP regression evidence with zero LightRAG calls.
- [ ] Operator acknowledgment of the Ollama listener prerequisite and host-configuration ownership boundary.
