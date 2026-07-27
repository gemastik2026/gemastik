# LightRAG and MinerU AI-Plane Optimization Design

**Date:** 2026-07-28
**Status:** Approved for implementation planning

## 1. Objective

Simplify and optimize the LightRAG/MinerU data plane on the AI server while:

- keeping all document content and model inference local;
- replacing the existing `qwen3:14b` LightRAG role routing with the approved
  Gemma 4 role profile;
- running MinerU with the supported `hybrid-http-client` backend and
  `effort=high`;
- using the purpose-built MinerU VLM through vLLM for document parsing;
- deliberately running a second LightRAG VLM enrichment pass through Ollama;
- moving embedding to Ollama and consolidating reranking with MinerU's GPU
  inference runtime;
- building custom production images instead of deploying a prebuilt LightRAG
  application image;
- reducing the AI-plane Compose topology from six containers to four;
- rebuilding every LightRAG workspace from source so that old and new pipeline
  outputs never mix; and
- removing obsolete project images, model data, and build cache without
  changing the AI server's Ollama configuration.

## 2. Approved Decisions

The approved model profile is:

| Role | Model |
|---|---|
| Extract | `gemma4:e4b-it-qat` |
| Query | `gemma4:e2b-it-bf16` |
| Keyword | `gemma4:e2b-it-bf16` |
| LightRAG VLM | `gemma4:e4b-it-qat` |
| Embedding | `bge-m3` |
| Reranker | `BAAI/bge-reranker-v2-m3` through vLLM |
| MinerU VLM | `opendatalab/MinerU2.5-Pro-2605-1.2B` |

Additional decisions:

- MiniMax M3 and OpenCode are not used.
- `qwen3:14b` is no longer referenced by the AI-plane, but it is not removed
  from Ollama.
- LightRAG is pinned to `lightrag-hku[api]==1.5.4`.
- MinerU is pinned to `mineru==3.4.4`.
- MinerU uses `hybrid-http-client` with the official `effort=high` parameter.
- MinerU pipeline/layout/OCR work executes without GPU access.
- MinerU VLM inference executes in a separate vLLM process on GPU 1.
- `VLM_PROCESS_ENABLE=true`; LightRAG enriches visual content again after
  MinerU parsing.
- `skill-evaluator` is removed.
- `office-converter` is removed; MinerU receives supported Office inputs
  directly.
- The dedicated vLLM reranker container is removed, but the validated BGE
  reranker remains and runs beside the MinerU model in one GPU container.
- The MinerU API and combined inference containers share one custom image and
  read-only model stores.
- All LightRAG workspaces are reindexed from source.
- Only the active AI-plane release is retained after successful cutover.

## 3. Scope

### 3.1 In scope

- LightRAG adapter dependencies, role routing, VLM enrichment, embedding, and
  the consolidated vLLM rerank binding.
- MinerU API, VLM serving, parsing configuration, model storage, and output
  retention.
- AI-plane Compose services, networks, health checks, resource limits, and
  release verification.
- Removal of the skill evaluator, office converter, and dedicated vLLM
  reranker container.
- Workspace reindexing, cutover, temporary rollback, and project-scoped
  cleanup.
- Tests, benchmarks, observability, and documentation required by the new
  pipeline.

### 3.2 Out of scope

- Changing the AI server's Ollama daemon, systemd unit, environment, GPU
  scheduler, port, storage path, or keep-alive defaults.
- Deleting any model already present in Ollama.
- Moving Ollama into Compose.
- Changing the platform-to-AI-server SSH tunnel or the adapter's private
  external API contract.
- Adding a public MinerU, vLLM, PostgreSQL, or Ollama endpoint.
- Retaining the previous AI-plane release after the new release has passed
  acceptance.
- Firecrawl migration work, which is covered by the separate Firecrawl
  AI-server migration design.

## 4. Current State and Design Evidence

The current AI-plane Compose project contains:

1. `lightrag-adapter`
2. `skill-evaluator`
3. `lightrag-postgres`
4. `mineru`
5. `vllm-reranker`
6. `office-converter`

The current LightRAG adapter is a custom, signed, multi-tenant API. It owns
workspace isolation, idempotency, document limits, references, and the
platform-facing contract. Replacing it with the upstream LightRAG server would
break those guarantees, so the adapter remains custom.

The previous dependency set installed LightRAG from a Git revision with
`api`, `offline-storage`, and `offline-llm` extras. The new build uses the
stable PyPI release and an explicit minimal dependency set for the storage and
model bindings actually used.

The existing MinerU image is approximately 17.2 GB and combines a CUDA runtime,
pipeline dependencies, and local model execution. The current compatibility
layer is internally inconsistent: the function named
`enforce_mineru_high_effort` patches requests to `medium`. MinerU 3.4.4 supports
`effort=high` directly, so the patch must be removed rather than revised.

The AI server has two NVIDIA GeForce RTX 3090 GPUs with 24 GiB VRAM each.
Design-time inference measurements used the same non-sensitive repository
image, prompt, and 256-token output limit:

| Backend | First measured request | Warm median | Model |
|---|---:|---:|---|
| vLLM | 1.046 s after service readiness | 0.602 s | MinerU2.5 Pro 1.2B |
| Ollama | 12.253 s, including 5.703 s load | 2.113 s | Gemma 4 E4B QAT |

The purpose-built MinerU model was about 3.5 times faster by warm
request latency in this controlled comparison. Its vLLM service required about
52 seconds to initialize, including model loading, compilation, KV-cache
creation, and multimodal warm-up. The service therefore remains long-lived and
readiness-gated.

During this benchmark, the existing BGE vLLM reranker remained active on GPU 1.
Both processes used approximately 13.4 GiB of the available 24 GiB, proving
that the two models can coexist on the selected GPU. The production MinerU
process uses a lower `gpu-memory-utilization` value than the benchmark, leaving
additional headroom.

The approved `qllama/bge-reranker-v2-m3:q8_0` model was also probed against
the AI server's unchanged Ollama 0.32.4 runtime. The installed model resolved
to digest
`06e0e64a6f61718d27f8ad90abb04d62ffdb0af416f270b273aabd43cbfb91cd`,
but even one `/api/embed` input returned HTTP 500 after the underlying
llama-server process aborted with:

```text
GGML_ASSERT(n_outputs_max <= cparams.n_outputs_max) failed
```

Ollama also has no supported first-class rerank endpoint. The qllama model
therefore remains installed but is not used or deleted by this design. The
known-good BGE Hugging Face weights continue through vLLM instead.

MinerU officially supports an OpenAI-compatible model server for
`hybrid-http-client`, while `hybrid-http-client` retains local pipeline and
Torch dependencies. Relevant upstream references:

- [MinerU quick usage](https://github.com/opendatalab/MinerU/blob/master/docs/en/usage/quick_usage.md)
- [MinerU upstream Compose](https://github.com/opendatalab/MinerU/blob/master/docker/compose.yaml)
- [MinerU2.5-Pro-2605-1.2B model card](https://huggingface.co/opendatalab/MinerU2.5-Pro-2605-1.2B)
- [LightRAG repository](https://github.com/HKUDS/LightRAG)

## 5. Target Runtime Architecture

### 5.1 Services

The target Compose project contains four containers:

| Service | Responsibility | Acceleration |
|---|---|---|
| `lightrag-adapter` | Private API, tenant isolation, ingestion, query, model routing, and rerank adapter | CPU plus host Ollama |
| `lightrag-postgres` | KV, vector, Apache AGE graph, and document status storage | CPU |
| `mineru-api` | Native document API plus layout/OCR pipeline | CPU only |
| `ai-inference` | MinerU2.5 Pro generation and BGE reranker pooling through two supervised vLLM processes | GPU 1 |

Ollama remains an independently managed host service outside Compose.

The following services are deleted:

- `skill-evaluator`;
- `office-converter`; and
- the dedicated `vllm-reranker` container.

### 5.2 Network boundaries

The design uses separate Compose networks:

- an adapter/storage network for `lightrag-adapter` and
  `lightrag-postgres`;
- an adapter/MinerU network for `lightrag-adapter` and `mineru-api`; and
- an inference network for `mineru-api`, `lightrag-adapter`, and
  `ai-inference`.

The MinerU networks are internal. `mineru-api` does not join the PostgreSQL
network. Inside `ai-inference`, the MinerU generation port is used only by
`mineru-api`, while the rerank port is used only by `lightrag-adapter`.

Only the existing LightRAG adapter port is published:

```text
127.0.0.1:9621:9621
```

PostgreSQL, MinerU API, and both inference endpoints publish no host ports. The
adapter keeps its existing host-gateway path to Ollama.

### 5.3 Startup order

Readiness dependencies are:

1. PostgreSQL/AGE/pgvector becomes healthy.
2. `ai-inference` loads both exact models, completes multimodal warm-up, and
   passes the rerank health probe.
3. `mineru-api` becomes healthy and can reach the MinerU endpoint in
   `ai-inference`.
4. `lightrag-adapter` verifies storage, MinerU, Ollama models, and the active
   pipeline profile before becoming ready.

Liveness and readiness remain distinct. A model still loading must make a
service unready, not dead.

## 6. Images and Version Policy

### 6.1 LightRAG adapter image

`gemastik/lightrag-adapter:<release-sha>` is built from a Python slim base
pinned by digest and installs:

- `lightrag-hku[api]==1.5.4`;
- the adapter application;
- the exact PostgreSQL/AGE/vector drivers used by the selected LightRAG
  storage implementations;
- the Ollama client and bounded HTTP dependencies; and
- no offline LLM runtime.

`offline-storage` and `offline-llm` extras are removed. Required storage drivers
are declared directly rather than inherited from a broad offline bundle.

### 6.2 Shared MinerU image

`gemastik/mineru:<release-sha>` is a custom image built from a vLLM-compatible
base pinned by digest. The initial validated baseline is vLLM `0.25.1`.

The image installs a fully locked MinerU 3.4.4 dependency set equivalent to:

```text
mineru[pipeline,vllm]==3.4.4
```

Both `mineru-api` and `ai-inference` use this image. Docker stores the image
layers once, while the containers use different entry points, networks,
devices, and resource limits. The inference entry point supervises two vLLM
processes.

Model weights are not copied into the image. `mineru-api` mounts only the
pipeline model store; `ai-inference` mounts the MinerU VLM and BGE reranker
stores. Every model mount is read-only.

### 6.3 PostgreSQL image

The PostgreSQL image remains custom because the runtime needs PostgreSQL 16,
pgvector, and Apache AGE together. Every base, extension revision, and build
input is pinned.

### 6.4 Locking

`models.lock.json` or its successor records:

- Python package versions and lock hashes;
- base image digests;
- LightRAG and MinerU versions;
- Ollama model names and expected digests;
- MinerU model repository and immutable revision;
- embedding dimensions and prefix policy;
- BGE reranker repository and immutable revision;
- model context limits;
- vLLM runtime parameters; and
- the complete pipeline profile hash.

Container images never use a mutable production tag. Ollama calls may require
a model name rather than a digest, so release verification must compare the
resolved local digest to the lock before readiness succeeds.

## 7. Ollama Boundary and Model Routing

### 7.1 Immutable server configuration

Implementation must not:

- edit the Ollama systemd unit;
- set or change Ollama daemon environment variables;
- change `CUDA_VISIBLE_DEVICES` for Ollama;
- change its port, bind address, storage path, GPU policy, scheduler, or
  keep-alive defaults;
- restart Ollama as part of an AI-plane release unless an operator separately
  requests it; or
- remove any existing Ollama model, including `qwen3:14b`.

The qllama reranker model already pulled by the operator is left in place but
is not part of the active pipeline. Existing Gemma and BGE-M3 embedding model
digests are verified, not reinstalled when already correct.

`ai-inference` is limited to GPU 1 by Docker. Its MinerU process initially uses
`gpu-memory-utilization=0.30`; the pooling reranker uses a separately bounded
allocation. Ollama retains its existing GPU selection behavior. An inference
startup VRAM failure is reported and leaves the AI-plane unready; the release
process must not attempt to repair it by altering Ollama.

### 7.2 Role behavior

| Role | Model | Thinking | Context | Concurrency |
|---|---|---:|---:|---:|
| Extract | `gemma4:e4b-it-qat` | off | 8K | 1 |
| Query | `gemma4:e2b-it-bf16` | on | 32K | bounded |
| Keyword | `gemma4:e2b-it-bf16` | off | 8K | bounded |
| LightRAG VLM | `gemma4:e4b-it-qat` | off | 8K | 1 |
| Embedding | `bge-m3` | not applicable | 8K | bounded batch |
| Reranker | `BAAI/bge-reranker-v2-m3` via vLLM | not applicable | bounded pair | bounded batch |

Extract and VLM use the same model to avoid an additional large model family.
Query and keyword likewise share one model. `qwen3:14b` is not a fallback.

## 8. MinerU Design

### 8.1 Combined inference service

`ai-inference` runs two supervised vLLM processes:

| Internal endpoint | Model | Mode | Consumer |
|---|---|---|---|
| `:30000` | `MinerU2.5-Pro-2605-1.2B` | multimodal generation | `mineru-api` |
| `:8001` | `BAAI/bge-reranker-v2-m3` | pooling/classify | `lightrag-adapter` |

The MinerU process runs `mineru-openai-server` with:

- the immutable local `MinerU2.5-Pro-2605-1.2B` path;
- a stable served-model name;
- `max-model-len=8192`;
- `max-num-seqs=1`;
- `gpu-memory-utilization=0.30`;
- the model's official generation configuration;
- request-content logging disabled; and
- an endpoint that becomes ready only after multimodal warm-up.

The reranker process preserves the currently validated vLLM
pooling/classification configuration and immutable Hugging Face revision. It
disables request-content logging and exposes only its internal health and
rerank endpoints.

A small PID-1 supervisor starts both processes, forwards termination signals,
and exits the entire container if either child exits. The aggregate health
check requires both endpoints. Restarting the container reloads both stateless
models; MinerU tasks and queries fail explicitly and use their existing bounded
retry behavior.

The container is assigned GPU 1. It does not access PostgreSQL, Ollama, or the
public network.

### 8.2 API and pipeline service

`mineru-api`:

- executes the pipeline on CPU;
- accepts PDF, image, DOCX, PPTX, and XLSX directly;
- always uses `hybrid-http-client`;
- always uses the configuration-owned MinerU endpoint in `ai-inference`;
- passes `effort=high` through MinerU's supported API;
- enables table and formula parsing;
- keeps MinerU image analysis disabled because LightRAG performs the deliberate
  post-parse visual enrichment pass;
- permits only one active ingestion;
- applies the existing 900-second maximum parse timeout; and
- never silently selects `medium`, `hybrid-auto-engine`, a remote service, or
  a different model.

The old effort monkeypatch is deleted. A test must fail if the deprecated patch
marker or forced `medium` value remains.

### 8.3 HTTP-client safety

MinerU requires `--allow-public-http-client` when binding its API to a
container address. It is allowed here only under all of these controls:

- no host port is published;
- the service is on internal Compose networks;
- only the adapter can submit parsing requests;
- the adapter does not proxy caller-supplied `backend` or `server_url` fields;
- the configured server URL resolves only to the MinerU port in
  `ai-inference`; and
- tests prove a platform caller cannot override the backend or target.

### 8.4 Local models and output retention

Runtime environment includes:

```text
MINERU_MODEL_SOURCE=local
HF_HUB_OFFLINE=1
TRANSFORMERS_OFFLINE=1
```

Pipeline and VLM model directories are read-only. Runtime download is a release
failure.

Task results are retained for one hour and cleaned every five minutes.
LightRAG copies all required artifacts before MinerU cleanup. Existing limits
remain:

- 20 MiB per source file;
- 500 PDF pages;
- 500 extracted images; and
- 25 million pixels per image.

## 9. LightRAG Design

### 9.1 Adapter contract

The custom adapter retains:

- signed service-to-service requests;
- opaque workspace identifiers;
- storage-safe internal workspace names;
- tenant isolation;
- idempotent ingestion;
- bounded input size and type validation;
- stable query/error contracts;
- reference normalization; and
- private loopback exposure through the existing SSH tunnel.

The upstream LightRAG API is installed as requested but does not replace this
contract.

### 9.2 Visual enrichment

`VLM_PROCESS_ENABLE=true`.

MinerU first creates structured Markdown/JSON and associated visual artifacts.
LightRAG then invokes `gemma4:e4b-it-qat` for the supported post-parse visual
enrichment stage. This is intentional duplicate visual analysis with different
responsibilities:

- MinerU VLM: document parsing and structural reconstruction;
- LightRAG VLM: semantic enrichment for downstream retrieval.

The pipeline profile records that the second pass is enabled so an index built
without it cannot be treated as compatible.

### 9.3 Embedding

`bge-m3` remains a 1024-dimensional embedding model with the approved prefix
policy. Every response is checked for:

- expected batch length;
- exactly 1024 finite values per vector; and
- no NaN or infinite values.

Malformed embeddings fail the affected operation; a neutral-vector fallback
must not silently contaminate a rebuilt production index.

### 9.4 Reranking

The adapter retains its validated vLLM rerank binding and points it to the BGE
endpoint inside `ai-inference`. It:

- uses the exact locked `BAAI/bge-reranker-v2-m3` revision;
- truncates documents at the configured bounded token count;
- submits bounded batches;
- requires finite scalar relevance scores;
- preserves candidate identity and ordering; and
- fails with `RERANKER_UNAVAILABLE` if the endpoint or response is invalid.

The adapter must pass a fixed relevance corpus before release. There is no
fallback to unreranked results, cosine similarity, qllama through Ollama, or a
different model.

## 10. End-to-End Data Flow

1. The platform sends an authenticated ingestion request to
   `lightrag-adapter`.
2. The adapter validates the source, workspace, size, and idempotency key.
3. PDF, image, DOCX, PPTX, or XLSX is sent directly to `mineru-api`.
4. MinerU pipeline work performs layout analysis and OCR on CPU.
5. Pages requiring VLM processing are sent by `hybrid-http-client` to the
   MinerU endpoint in `ai-inference` with `effort=high`.
6. MinerU returns structured content and retained visual artifacts.
7. LightRAG performs its second VLM enrichment pass through Ollama Gemma E4B.
8. Gemma E4B extracts graph entities and relationships.
9. BGE-M3 creates vector embeddings.
10. PostgreSQL, pgvector, and Apache AGE store document, vector, graph, and
    status records under the isolated workspace.
11. A query performs mixed retrieval.
12. The adapter scores candidates through the BGE endpoint in
    `ai-inference`.
13. Gemma E2B generates the grounded answer.
14. References are emitted before the first answer token.

## 11. Resource and Concurrency Policy

Initial limits are:

- one active ingestion;
- one MinerU VLM request and bounded BGE reranker batches sharing GPU 1;
- one LightRAG visual-enrichment request;
- one entity-extraction request per active insertion;
- bounded embedding and reranking batches;
- bounded query concurrency under the existing workload lease coordinator;
- 8K context for extract, keyword, and VLM;
- 32K context only for query; and
- no unbounded completion or document batch.

The release smoke test records CPU, host RAM, GPU utilization, VRAM, model load
latency, warm inference latency, parse latency, and disk growth. A resource
limit may be tuned only through a reviewed lock/profile change, not an
unrecorded server edit.

## 12. Health, Observability, and Errors

### 12.1 Health

Adapter readiness reports distinct dependency states for:

- PostgreSQL/AGE/pgvector;
- Ollama reachability and model-digest matches;
- MinerU API;
- both supervised `ai-inference` endpoints;
- reranker contract; and
- active pipeline profile.

The adapter is not ready while a required model is missing, a digest is wrong,
vLLM is warming, storage migrations are incomplete, or the reindex cutover is
not active.

### 12.2 Logging and metrics

Record:

- duration of upload, pipeline/OCR, MinerU VLM, LightRAG VLM, extraction,
  embedding, reranking, and query;
- queue depth and active task count;
- role name, model name, and digest;
- cleanup counts and reclaimed bytes;
- CPU, RAM, GPU, VRAM, and disk growth; and
- a hashed workspace identifier.

Do not log prompts, document text, images, embeddings, signing secrets, or
raw workspace identifiers.

### 12.3 Stable failures

The platform-facing error vocabulary includes:

- `OLLAMA_UNAVAILABLE`;
- `MINERU_UNAVAILABLE`;
- `VLM_UNAVAILABLE`;
- `RERANKER_UNAVAILABLE`;
- `DOCUMENT_PARSE_FAILED`; and
- `MODEL_PROFILE_MISMATCH`.

Every dependency failure is explicit. No operation silently changes model,
backend, effort, parser, VLM policy, or reranking policy.

## 13. Migration and Reindex

### 13.1 Preflight

Before maintenance:

1. Build and verify the three custom images.
2. Verify all required active Ollama model digests.
3. Verify both immutable GPU model revisions.
4. Start both inference processes and run the fixed relevance contract against
   the BGE endpoint.
5. Warm MinerU VLM on GPU 1.
6. Run a MinerU `hybrid-http-client` smoke parse.
7. Inventory every workspace and prove its source documents are available.
8. Estimate temporary database, model, image, and build-cache headroom.

Preflight failure does not stop the active stack.

### 13.2 Cutover

1. Pause new ingestion and query requests.
2. Retain the old database and active images only as a temporary rollback set.
3. Create a fresh LightRAG database/volume.
4. Start the four target services.
5. Reindex every workspace from original sources.
6. Run the complete acceptance suite.
7. Activate the new database behind the same loopback adapter endpoint.
8. Resume ingestion and query.
9. Observe the new stack through a bounded validation window.
10. Delete the temporary rollback set after acceptance.

The embedding model is unchanged, but a full rebuild is still mandatory
because extraction, parsing, VLM enrichment, and reranking behavior all change.
No old graph, vector, document status, or parser artifact is imported.

### 13.3 Rollback

Until acceptance, rollback restores:

- the old Compose service set;
- the old LightRAG database/volume;
- the old active image tags; and
- the previous adapter endpoint on the same loopback port.

After acceptance and cleanup, no previous release is retained. A later rollback
would require a fresh deployment and reindex from source.

## 14. Cleanup and Retention

Cleanup is explicit and restricted to AI-plane-owned targets.

After successful cutover:

- remove the skill evaluator container, image, build target, tests that assert
  its runtime presence, and evaluator-only data;
- remove the office converter container, LibreOffice image, work directory,
  release hooks, and converter-only code;
- remove the dedicated vLLM reranker container and redundant image reference,
  while retaining the exact Hugging Face weights under the shared inference
  model store;
- remove superseded MinerU CUDA image tags;
- remove inactive AI-plane release image tags;
- remove the old LightRAG database/index after acceptance;
- remove expired MinerU outputs;
- remove build cache only when ownership can be proven by project labels,
  builder scope, or an explicit cache path; and
- keep only the active release.

The cleanup command must first print the exact targets and estimated sizes.
Global commands such as `docker system prune` are forbidden.

Cleanup must not:

- delete or reconfigure Ollama;
- remove `qwen3:14b` or any other existing Ollama model;
- touch Firecrawl, platform, Supabase, or unrelated Docker artifacts; or
- delete source documents required for future reindexing.

## 15. Testing and Acceptance

### 15.1 Unit tests

- Exact model role mapping and options.
- Pipeline-profile hashing.
- LightRAG 1.5.4 configuration compatibility.
- Supported high-effort MinerU configuration with no monkeypatch.
- Reranker scalar validation, ordering, batch identity, truncation, and
  timeout.
- Finite 1024-dimensional embeddings.
- Internal URL validation and caller rejection for `backend`/`server_url`.
- Removal of evaluator and office-converter configuration paths.

### 15.2 Integration tests

- All four services reach readiness in dependency order, including both child
  processes in `ai-inference`.
- PDF text, scanned PDF, image, DOCX, PPTX, and XLSX ingestion.
- Table, formula, OCR, and complex-layout output.
- Verified `hybrid-http-client` and `effort=high`.
- Verified second LightRAG VLM pass.
- Mixed retrieval, vLLM reranking, answer generation, and references.
- Workspace isolation and idempotent retry.
- MinerU result copy before retention cleanup.

### 15.3 Failure tests

- Ollama unavailable.
- Required Ollama model missing or digest mismatch.
- MinerU VLM warming, timeout, malformed response, or VRAM failure.
- MinerU API timeout or task cleanup race.
- Either inference child exits or fails aggregate readiness.
- Reranker non-scalar, non-finite, reordered, or irrelevant output.
- PostgreSQL restart during ingestion.
- Disk-headroom preflight failure.
- Reindex interruption and rollback.

### 15.4 Security tests

- Only `127.0.0.1:9621` is published.
- MinerU API and VLM are unreachable from the host/public network.
- A platform caller cannot choose a MinerU backend or server URL.
- Logs contain no document body, image payload, prompt, embedding, or secret.
- Cross-workspace reads and references are impossible.

### 15.5 Release acceptance

Release acceptance requires:

- four and only four AI-plane Compose containers;
- three unique custom AI-plane images;
- exact locked model digests;
- successful representative ingestion for every supported input type;
- evidence of both MinerU VLM and LightRAG VLM stages;
- relevance-correct BGE reranking through the shared inference container;
- references before answer streaming;
- a clean rebuild with no mixed old index data;
- resource and latency results recorded against the benchmark baseline;
- successful temporary rollback rehearsal; and
- an explicit post-cutover cleanup inventory.

## 16. Expected Outcome

The resulting system:

- reduces the AI-plane from six containers to four;
- removes the evaluator, LibreOffice, and the dedicated reranker container;
- consolidates MinerU API and VLM dependencies into one shared custom image;
- uses the faster purpose-built MinerU model for document parsing;
- uses Gemma 4 locally for LightRAG extraction, query, keywords, and visual
  enrichment;
- keeps embedding local through Ollama and reranking local through the shared
  GPU inference container;
- rebuilds every workspace under one consistent pipeline profile;
- bounds MinerU output retention and Docker artifact growth; and
- leaves the AI server's Ollama configuration untouched.
