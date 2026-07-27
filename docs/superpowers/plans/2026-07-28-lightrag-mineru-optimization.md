# LightRAG and MinerU Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy a four-container AI plane that runs LightRAG 1.5.4 with the approved Gemma/BGE profile, MinerU 3.4.4 through `hybrid-http-client` at `effort=high`, and two supervised vLLM models on GPU 1, then rebuild every workspace from source and safely remove superseded project artifacts.

**Architecture:** Keep the signed multi-tenant LightRAG adapter and PostgreSQL storage, replace the GPU-enabled MinerU and standalone reranker with a CPU-only `mineru-api` plus a shared-image `ai-inference` service that supervises MinerU VLM and BGE reranker processes. Ollama remains a host-managed dependency whose model digests are verified but whose daemon, configuration, models, and lifecycle are never changed by this implementation.

**Tech Stack:** Python 3.13, FastAPI, LightRAG 1.5.4, MinerU 3.4.4, vLLM 0.25.1, Ollama HTTP API, PostgreSQL 16, pgvector, Apache AGE, Docker Compose, pytest, Bats, TypeScript, Vitest, Supabase PostgreSQL.

## Global Constraints

- LightRAG must be installed as `lightrag-hku[api]==1.5.4`; do not use the upstream prebuilt application image.
- MinerU must be installed as `mineru[pipeline,vllm]==3.4.4` and run with `hybrid-http-client`, `effort=high`, table parsing enabled, formula parsing enabled, and MinerU image analysis disabled.
- Role routing is exact: extract `gemma4:e4b-it-qat`, query `gemma4:e2b-it-bf16`, keyword `gemma4:e2b-it-bf16`, LightRAG VLM `gemma4:e4b-it-qat`, embedding `bge-m3`, reranker `BAAI/bge-reranker-v2-m3`, MinerU VLM `opendatalab/MinerU2.5-Pro-2605-1.2B`.
- Extract, keyword, and LightRAG VLM use 8192-token contexts; query alone uses 32768; extract and VLM concurrency is one.
- Completion caps are exact: extract 768, query 4096, keyword 512, and LightRAG VLM 1024 tokens.
- `VLM_PROCESS_ENABLE=true`; the LightRAG VLM pass after MinerU parsing is intentional and must be observable.
- BGE-M3 embeddings must contain exactly 1024 finite values per input; malformed vectors fail the operation and never become neutral or sanitized vectors.
- Reranking must use the locked Hugging Face BGE model through vLLM; qllama, cosine-only ordering, and unreranked fallbacks are forbidden.
- `qwen3:14b` and `qllama/bge-reranker-v2-m3:q8_0` may remain installed in Ollama but must not be referenced by the active AI-plane profile.
- Do not edit, restart, reconfigure, relocate, prune, pull, or delete anything in the host Ollama service.
- The target Compose project has exactly `lightrag-adapter`, `lightrag-postgres`, `mineru-api`, and `ai-inference`; only `127.0.0.1:9621` is published.
- `mineru-api` has no GPU device; `ai-inference` alone receives Docker GPU device ID `1`.
- MinerU API output retention is 3600 seconds and cleanup polling is 300 seconds.
- Existing limits remain 20 MiB per file, 500 PDF pages, 500 extracted images, 25 million pixels per image, one active ingestion, and a 900-second parse timeout.
- Reindex uses a fresh AI-plane PostgreSQL/index slot and original platform sources; no graph, vector, status row, or parser artifact is copied from the previous index.
- Only the active release remains after acceptance; rollback data exists only until the campaign is accepted.
- Cleanup is project-scoped, inventories exact targets first, and never invokes `docker system prune`.
- Preserve unrelated worktree changes. Before each task, inspect `git status --short`, stage only the files listed by that task, and verify the staged diff before committing.

## Compatibility Note Discovered During Planning

LightRAG 1.5.4's `MinerURawClient._local_form_data()` sends `backend` but does
not send MinerU 3.4.4's `effort` or `server_url` fields. Leaving the package
unchanged would silently select `medium` and fail to bind the intended remote
VLM endpoint. Task 1 applies a deterministic build-time source patch to the
locked LightRAG wheel and adds the two fields to its MinerU cache signature.
This replaces and deletes the current runtime monkeypatch; it does not mutate
classes after process startup.

## Target File Map

### Adapter and model profile

- `systems/ai-plane/pyproject.toml`: minimal direct adapter dependencies and the exact LightRAG release.
- `systems/ai-plane/requirements.lock`: hash-locked transitive Python environment.
- `systems/ai-plane/adapter.Dockerfile`: reproducible LightRAG wheel patch and adapter build.
- `systems/ai-plane/patches/lightrag-1.5.4-mineru-http-client.patch`: version-scoped `effort`/`server_url` and cache-signature support.
- `systems/ai-plane/models.lock.json`: immutable image, package, Ollama, MinerU, reranker, and runtime profile values.
- `systems/ai-plane/app/config.py`: typed endpoints, exact role values, parser policy, and profile hash.
- `systems/ai-plane/app/models.py`: role callbacks, strict embeddings, strict reranking, and LightRAG construction.
- `systems/ai-plane/app/dependencies.py`: dependency probes and locked-model verification separated from HTTP routing.
- `systems/ai-plane/app/errors.py`: typed internal dependency failures mapped to stable public error codes.
- `systems/ai-plane/app/telemetry.py`: content-free stage timing and resource counters.

### Document pipeline

- `systems/ai-plane/app/documents.py`: direct MinerU admission for PDF, image, DOCX, PPTX, and XLSX.
- `systems/ai-plane/app/office.py`: deleted; no converter client remains.
- `systems/ai-plane/app/mineru_compat.py`: deleted; no runtime patch remains.
- `systems/ai-plane/converter/`: deleted; no LibreOffice build or worker remains.
- `systems/platform/web/lib/knowledge/schema.ts`: approved file-format validation.
- `systems/platform/web/lib/knowledge/service.ts`: secure inspection and upload of approved binary formats.
- `systems/platform/web/worker/knowledge-worker.ts`: complete media-type forwarding to the adapter.

### Shared MinerU image and inference runtime

- `systems/ai-plane/mineru/Dockerfile`: shared locked image used by both MinerU services.
- `systems/ai-plane/mineru/requirements.lock`: MinerU/vLLM transitive dependency lock.
- `systems/ai-plane/mineru/mineru-api.json`: pipeline-only local model mapping.
- `systems/ai-plane/mineru/inference_supervisor.py`: PID-1 child supervision, warm-up, signal forwarding, and aggregate health.
- `systems/ai-plane/mineru/inference_health.py`: health command used by Docker without exposing a third port.
- `systems/ai-plane/compose.yml`: four services, three internal networks, least-privilege mounts, dependency order, and resource bounds.
- `systems/ai-plane/compose.test.yml`: test-only loopback ports for dependency fault injection.

### Migration, release, and cleanup

- `systems/platform/web/supabase/migrations/20260728090000_lightrag_full_reindex_campaign.sql`: reversible campaign ledger for permanent knowledge, live review candidates, and non-expired conversation attachments.
- `systems/platform/web/scripts/reindex-lightrag.ts`: source-safe inventory, reingest, wait, accept, and rollback CLI.
- `systems/platform/web/lib/lightrag/reindex-sources.ts`: reloads web-candidate objects and decrypts retained attachment originals without logging source identifiers.
- `systems/ai-plane/release/verify-runtime-models.py`: immutable local model and Ollama digest checks.
- `systems/ai-plane/release/preflight.py`: disk, source inventory, model, health, and relevance gates.
- `systems/ai-plane/release/remote-release.sh`: candidate index slots, activation, rollback, and accepted cleanup.
- `systems/ai-plane/release/cleanup.py`: exact project-owned deletion inventory plus confirmation digest.
- `scripts/ai-plane-release`: operator-facing command forwarding.
- `docs/operations/lightrag-ai-plane.md`: full deployment, reindex, rollback, retention, and recovery runbook.
- `docs/quality/lightrag-mineru-acceptance.md`: executable acceptance checklist and recorded evidence schema.

---

### Task 1: Lock LightRAG 1.5.4 and Bridge Its MinerU 3.4.4 Request Gap

**Files:**
- Create: `systems/ai-plane/patches/lightrag-1.5.4-mineru-http-client.patch`
- Create: `systems/ai-plane/tests/unit/test_dependency_profile.py`
- Modify: `systems/ai-plane/pyproject.toml:1-35`
- Modify: `systems/ai-plane/requirements.lock`
- Modify: `systems/ai-plane/adapter.Dockerfile:1-24`
- Modify: `systems/ai-plane/models.lock.json:1-38`

**Interfaces:**
- Consumes: PyPI wheels `lightrag-hku==1.5.4` and `mineru==3.4.4`.
- Produces: patched `MinerURawClient._local_form_data() -> dict[str, str]` that emits `effort` and `server_url`, and a cache signature that changes when either configured value changes.

- [ ] **Step 1: Write failing dependency and patch-contract tests**

```python
def test_adapter_uses_exact_lightrag_release() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    dependencies = project["project"]["dependencies"]
    assert "lightrag-hku[api]==1.5.4" in dependencies
    assert all("offline-llm" not in item and "offline-storage" not in item for item in dependencies)


def test_every_build_input_is_immutable() -> None:
    lock = json.loads((ROOT / "models.lock.json").read_text())
    assert lock["dockerImages"]["postgres:16.6-bookworm"].startswith("sha256:")
    assert len(lock["sourceRevisions"]["apache/age"]) == 40
    assert len(lock["sourceRevisions"]["pgvector/pgvector"]) == 40


def test_lightrag_patch_sets_supported_high_effort_and_internal_server() -> None:
    patch = (ROOT / "patches/lightrag-1.5.4-mineru-http-client.patch").read_text()
    assert '"effort": self.hybrid_effort' in patch
    assert '"server_url": self.local_server_url' in patch
    assert "MINERU_HYBRID_EFFORT" in patch
    assert "MINERU_LOCAL_SERVER_URL" in patch
    assert '"effort": "medium"' not in patch
    assert "_gemastik_fast_effort" not in patch
```

- [ ] **Step 2: Run the tests and confirm the old Git dependency fails**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_dependency_profile.py -q
```

Expected: FAIL because the dependency still references a Git commit and the patch file does not exist.

- [ ] **Step 3: Add the exact minimal dependency declaration**

Set the relevant `pyproject.toml` dependencies to:

```toml
dependencies = [
  "asyncpg==0.31.0",
  "fastapi==0.140.0",
  "httpx==0.28.1",
  "lightrag-hku[api]==1.5.4",
  "numpy==2.5.1",
  "nvidia-ml-py==13.580.82",
  "ollama==0.6.2",
  "pgvector==0.5.0",
  "Pillow==11.3.0",
  "pydantic==2.11.7",
  "pydantic-settings==2.10.1",
  "pypdf==6.1.0",
  "python-magic==0.4.27",
  "python-multipart==0.0.32",
  "uvicorn==0.35.0",
]
```

Keep only drivers that imports and storage initialization prove are required.

- [ ] **Step 4: Add the version-scoped build-time patch**

The patch must add these immutable fields to `MinerUParserOptions`, include
them in `signature()`, and submit them from `_local_form_data()`:

```python
hybrid_effort = os.getenv("MINERU_HYBRID_EFFORT", "").strip()
if hybrid_effort != "high":
    raise ValueError("MINERU_HYBRID_EFFORT must be high")
local_server_url = os.getenv("MINERU_LOCAL_SERVER_URL", "").strip().rstrip("/")
parsed_server_url = urlparse(local_server_url)
if (
    parsed_server_url.scheme != "http"
    or parsed_server_url.hostname != "ai-inference"
    or parsed_server_url.port != 30000
    or parsed_server_url.path not in ("", "/")
):
    raise ValueError("MINERU_LOCAL_SERVER_URL must be http://ai-inference:30000")
```

```python
"effort": self.hybrid_effort,
"server_url": self.local_server_url,
```

Use unified diff headers tied to paths inside `lightrag_hku-1.5.4`; the patch
must fail to apply if upstream file contents differ.

- [ ] **Step 5: Make the image patch the installed wheel deterministically**

Add this build sequence after package installation and before dropping root:

```dockerfile
COPY patches/lightrag-1.5.4-mineru-http-client.patch /tmp/lightrag.patch
RUN python3 -c "import importlib.metadata as m; assert m.version('lightrag-hku') == '1.5.4'" \
 && patch --batch --forward -p1 -d /usr/local/lib/python3.13/site-packages < /tmp/lightrag.patch \
 && python3 -c "import inspect; from lightrag.parser.external.mineru.client import MinerURawClient; source=inspect.getsource(MinerURawClient._local_form_data); assert 'effort' in source and 'server_url' in source"
```

Install `patch` only in the build layer and remove it with the other build-only
packages before the image is finalized.

- [ ] **Step 6: Regenerate the complete hash lock and record immutable package metadata**

Run the repository's Python lock workflow. If none exists, use:

```bash
cd systems/ai-plane
python3 -m pip install --user pip-tools==7.5.1
python3 -m piptools compile pyproject.toml --extra test --generate-hashes --output-file requirements.lock
```

Add `pythonPackages`, `lightrag`, `mineru`, and `runtimeProfile` objects to
`models.lock.json`; record version `1.5.4`, version `3.4.4`, vLLM `0.25.1`,
LightRAG tag commit `9a45b64c2ee25b1d806e90db926a8af37480bb16`, wheel
SHA-256 values from the generated lock, both model revisions, context limits,
`mineruGpuMemoryUtilization: 0.30`, and
`rerankerGpuMemoryUtilization: 0.20`.

- [ ] **Step 7: Verify the patch, lock, and adapter build**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_dependency_profile.py -q
python3 -m pip install --dry-run --require-hashes -r requirements.lock
AI_PLANE_RELEASE_SHA="$(git rev-parse HEAD)" docker build -f adapter.Dockerfile .
```

Expected: tests PASS, pip accepts every hash, and the image build proves the
patch applies exactly once.

- [ ] **Step 8: Commit the dependency boundary**

```bash
git add systems/ai-plane/pyproject.toml systems/ai-plane/requirements.lock \
  systems/ai-plane/adapter.Dockerfile systems/ai-plane/models.lock.json \
  systems/ai-plane/patches/lightrag-1.5.4-mineru-http-client.patch \
  systems/ai-plane/tests/unit/test_dependency_profile.py
git diff --cached --check
git commit -m "build: pin LightRAG and MinerU profiles"
```

### Task 2: Enforce the Approved Model Profile, Embedding Shape, and Rerank Contract

**Files:**
- Create: `systems/ai-plane/app/errors.py`
- Create: `systems/ai-plane/tests/unit/test_reranker.py`
- Modify: `systems/ai-plane/app/config.py:10-171`
- Modify: `systems/ai-plane/app/models.py:36-268`
- Modify: `systems/ai-plane/app/contracts.py:35-190`
- Modify: `systems/ai-plane/app/query.py:43-95`
- Modify: `systems/ai-plane/tests/unit/test_config.py:14-51`
- Modify: `systems/ai-plane/tests/unit/test_models.py:7-60`
- Modify: `systems/ai-plane/tests/unit/test_query.py:15-66`

**Interfaces:**
- Produces: `validate_embeddings(values: object, expected_count: int) -> numpy.ndarray`.
- Produces: `validated_vllm_rerank(query: str, documents: list[str], top_n: int | None = None) -> list[dict[str, int | float]]`.
- Produces: `DependencyFailure(code: StableDependencyCode, retryable: bool = True)`.

- [ ] **Step 1: Replace old model expectations with failing exact-profile tests**

```python
assert settings.extract_model == "gemma4:e4b-it-qat"
assert settings.query_model == "gemma4:e2b-it-bf16"
assert settings.keyword_model == "gemma4:e2b-it-bf16"
assert settings.vlm_model == "gemma4:e4b-it-qat"
assert settings.parser_rules == (
    "pdf:mineru-iteP,png:mineru-iteP,jpg:mineru-iteP,jpeg:mineru-iteP,"
    "webp:mineru-iteP,docx:mineru-iteP,pptx:mineru-iteP,xlsx:mineru-iteP,"
    "*:legacy-R"
)
assert settings.mineru_local_backend == "hybrid-http-client"
assert settings.mineru_hybrid_effort == "high"
assert settings.vlm_process_enable is True
```

Also assert the role options are 8192/32768/8192/8192 and that neither
`qwen3:14b` nor `qllama` occurs in `model_profile()`.

- [ ] **Step 2: Add failing malformed embedding and reranker tests**

```python
@pytest.mark.parametrize("payload", [
    [[0.0] * 1023],
    [[0.0] * 1025],
    [[float("nan")] * 1024],
    [[float("inf")] * 1024],
    [[0.0] * 1024, [0.0] * 1024],
])
def test_embedding_validation_rejects_wrong_shape_or_non_finite(payload):
    with pytest.raises(DependencyFailure, match="EMBEDDING_INVALID"):
        validate_embeddings(payload, expected_count=1)
```

```python
@pytest.mark.parametrize("results", [
    [{"index": 0, "relevance_score": float("nan")}],
    [{"index": 2, "relevance_score": 0.9}],
    [{"index": 0, "relevance_score": 0.8}, {"index": 0, "relevance_score": 0.7}],
    [{"index": 0, "relevance_score": 0.2}, {"index": 1, "relevance_score": 0.9}],
])
async def test_reranker_rejects_invalid_identity_score_or_order(monkeypatch, results):
    monkeypatch.setattr(models, "cohere_rerank", AsyncMock(return_value=results))
    with pytest.raises(DependencyFailure, match="RERANKER_UNAVAILABLE"):
        await validated_vllm_rerank("query", ["a", "b"])
```

- [ ] **Step 3: Run focused tests and confirm old neutral-vector behavior fails**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_config.py tests/unit/test_models.py \
  tests/unit/test_reranker.py tests/unit/test_query.py -q
```

Expected: FAIL on old contexts, disabled VLM, neutral/sanitized embeddings, and
unvalidated reranker responses.

- [ ] **Step 4: Implement typed dependency failures and strict vector validation**

```python
StableDependencyCode = Literal[
    "OLLAMA_UNAVAILABLE", "MINERU_UNAVAILABLE", "VLM_UNAVAILABLE",
    "RERANKER_UNAVAILABLE", "DOCUMENT_PARSE_FAILED",
    "MODEL_PROFILE_MISMATCH", "EMBEDDING_INVALID",
]


class DependencyFailure(RuntimeError):
    def __init__(self, code: StableDependencyCode, retryable: bool = True) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable
```

```python
def validate_embeddings(values: object, expected_count: int) -> np.ndarray:
    vectors = np.asarray(values, dtype=np.float32)
    if vectors.shape != (expected_count, 1024) or not np.isfinite(vectors).all():
        raise DependencyFailure("EMBEDDING_INVALID")
    return vectors
```

`safe_ollama_embed()` may retry a failed multi-item request one item at a time,
but every item must eventually pass this validator. Delete every `np.zeros()`
and `np.nan_to_num()` fallback.

- [ ] **Step 5: Implement strict rerank validation around the upstream binding**

```python
async def validated_vllm_rerank(
    query: str,
    documents: list[str],
    top_n: int | None = None,
    **_: Any,
) -> list[dict[str, int | float]]:
    try:
        results = await cohere_rerank(
            query=query,
            documents=documents,
            top_n=top_n,
            model="BAAI/bge-reranker-v2-m3",
            api_key="local-only",
            base_url=str(get_settings().rerank_url),
            enable_chunking=True,
            max_tokens_per_doc=480,
        )
    except Exception as error:
        raise DependencyFailure("RERANKER_UNAVAILABLE") from error
    indices = [item.get("index") for item in results]
    scores = [item.get("relevance_score") for item in results]
    valid_indices = (
        all(type(index) is int and 0 <= index < len(documents) for index in indices)
        and len(indices) == len(set(indices))
    )
    valid_scores = all(type(score) in (int, float) and math.isfinite(score) for score in scores)
    ordered = all(left >= right for left, right in zip(scores, scores[1:]))
    if not results or not valid_indices or not valid_scores or not ordered:
        raise DependencyFailure("RERANKER_UNAVAILABLE")
    return results
```

Pass this function as the `rerank_model_func` argument when constructing
`LightRAG`; do not provide another reranker path.

- [ ] **Step 6: Correct every role option and profile hash input**

Use one source of truth in `config.py` and have `models.py` consume it:

```python
ROLE_PROFILE = {
    "extract": {"model": "gemma4:e4b-it-qat", "thinking": False, "num_ctx": 8192, "max_output": 768},
    "query": {"model": "gemma4:e2b-it-bf16", "thinking": True, "num_ctx": 32768, "max_output": 4096},
    "keyword": {"model": "gemma4:e2b-it-bf16", "thinking": False, "num_ctx": 8192, "max_output": 512},
    "vlm": {"model": "gemma4:e4b-it-qat", "thinking": False, "num_ctx": 8192, "max_output": 1024},
}
```

Set the MinerU endpoint to `http://mineru-api:8000`, rerank endpoint to
`http://ai-inference:8001/v1/rerank`, backend to `hybrid-http-client`, and VLM
processing to true. Allow only `mineru-api` and `ai-inference` as their
respective internal hostnames.

- [ ] **Step 7: Map typed failures to stable stream errors**

Extend `StreamErrorEvent.code` and the OpenAPI enum additively with:

```text
OLLAMA_UNAVAILABLE
MINERU_UNAVAILABLE
VLM_UNAVAILABLE
RERANKER_UNAVAILABLE
DOCUMENT_PARSE_FAILED
MODEL_PROFILE_MISMATCH
```

Catch `DependencyFailure` before the generic exception in `QueryService` and
emit its exact code after an empty references event. Keep references before
the first answer token.

- [ ] **Step 8: Run focused and contract tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_config.py tests/unit/test_models.py \
  tests/unit/test_reranker.py tests/unit/test_query.py tests/contract -q
```

Expected: PASS with exact contexts and no malformed-vector fallback.

- [ ] **Step 9: Commit the active model profile**

```bash
git add systems/ai-plane/app/config.py systems/ai-plane/app/models.py \
  systems/ai-plane/app/errors.py systems/ai-plane/app/contracts.py \
  systems/ai-plane/app/query.py systems/ai-plane/tests/unit/test_config.py \
  systems/ai-plane/tests/unit/test_models.py \
  systems/ai-plane/tests/unit/test_reranker.py \
  systems/ai-plane/tests/unit/test_query.py \
  contracts/lightrag-adapter-v1.openapi.yaml
git diff --cached --check
git commit -m "feat: enforce local LightRAG model profile"
```

### Task 3: Send Every Supported Binary Format Directly to MinerU

**Files:**
- Delete: `systems/ai-plane/app/office.py`
- Delete: `systems/ai-plane/app/mineru_compat.py`
- Delete: `systems/ai-plane/tests/unit/test_office_converter.py`
- Delete: `systems/ai-plane/tests/unit/test_mineru_compat.py`
- Delete: `systems/ai-plane/converter/Dockerfile`
- Delete: `systems/ai-plane/converter/worker.py`
- Create: `systems/platform/web/tests/unit/knowledge-media-types.test.ts`
- Modify: `systems/ai-plane/app/documents.py:19-421`
- Modify: `systems/ai-plane/app/main.py:23-126`
- Modify: `systems/ai-plane/migrations/001_ai_plane_control.sql:35-48`
- Modify: `systems/ai-plane/tests/unit/test_documents.py`
- Modify: `systems/platform/web/lib/knowledge/schema.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts:34-45`
- Modify: `systems/platform/web/worker/knowledge-worker.ts:145-165`

**Interfaces:**
- Produces: `normalizeKnowledgeMediaType(value: string): AdapterMediaType` supporting the same complete set as `DocumentMetadata.mediaType`.
- Preserves: Office ZIP safety inspection, file-size limits, PDF limits, and image pixel limits.

- [ ] **Step 1: Write failing direct-ingestion tests**

Add a parameterized adapter test:

```python
@pytest.mark.parametrize(
    ("media_type", "suffix"),
    [
        ("application/pdf", ".pdf"),
        ("image/png", ".png"),
        ("image/jpeg", ".jpg"),
        ("image/webp", ".webp"),
        ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
        ("application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"),
        ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"),
    ],
)
async def test_supported_binary_is_enqueued_without_conversion(media_type, suffix, service, rag):
    metadata, body = valid_fixture(media_type)
    await service.enqueue(rag, metadata, body)
    path = service.input_root / rag.workspace / f"{metadata.documentKey}{suffix}"
    assert path.read_bytes() == body
```

Assert `DocumentService.__init__` has no `office_converter` or
`converter_data_dir` parameter.

- [ ] **Step 2: Write failing platform forwarding tests**

```typescript
it.each([
  ["application/pdf", "application/pdf"],
  ["image/png", "image/png"],
  ["image/jpeg", "image/jpeg"],
  ["image/webp", "image/webp"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document",
   "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation",
   "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
   "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
])("forwards %s unchanged", (input, expected) => {
  expect(normalizeKnowledgeMediaType(input)).toBe(expected);
});
```

- [ ] **Step 3: Run tests and confirm Office conversion assumptions fail**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_documents.py -q
cd ../platform/web
npm test -- --run tests/unit/knowledge-media-types.test.ts
```

Expected: FAIL because Office inputs are converted and the worker accepts only
PDF/text.

- [ ] **Step 4: Remove conversion while retaining admission safety**

Delete imports, constructor fields, derivative state, and conversion branches.
The enqueue body and media type become:

```python
enqueue_body = body
enqueue_media_type = metadata.mediaType
```

Retain `inspect_office()` and its blocked active-content suffix list. Preserve
the external v1 response shape by returning `derivative=None`; do not remove
the optional contract field in this task.

- [ ] **Step 5: Expand the fresh database media constraint**

Set the `gemastik_documents.media_type` check to the exact eleven media types
already declared by `DocumentMetadata`, including PDF, four text types, three
image types, and three Office Open XML types.

- [ ] **Step 6: Make platform validation binary-format aware**

In `service.ts`, dispatch inspection by normalized MIME:

```typescript
if (mimeType === "application/pdf") assertPdfHeader(bytes);
else if (mimeType.startsWith("image/")) assertImageSignature(bytes, mimeType);
else if (OFFICE_MEDIA_TYPES.has(mimeType)) assertZipSignature(bytes);
else assertUtf8Text(bytes);
```

Keep 20 MiB as the platform maximum and let the adapter perform deep PDF,
pixel, expanded-ZIP, and active-content checks.

- [ ] **Step 7: Delete runtime compatibility and converter artifacts**

```bash
git rm systems/ai-plane/app/office.py systems/ai-plane/app/mineru_compat.py \
  systems/ai-plane/tests/unit/test_office_converter.py \
  systems/ai-plane/tests/unit/test_mineru_compat.py \
  systems/ai-plane/converter/Dockerfile systems/ai-plane/converter/worker.py
```

Remove their imports and settings. A repository scan must return no
`OfficeConverter`, `_gemastik_fast_effort`, `force_fast_effort`, or
`hybrid-auto-engine` under `systems/ai-plane`.

- [ ] **Step 8: Run adapter and platform tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_documents.py tests/security/test_office_active_content.py -q
cd ../platform/web
npm test -- --run tests/unit/knowledge-media-types.test.ts
```

Expected: PASS and every binary format retains its original extension.

- [ ] **Step 9: Commit direct MinerU ingestion**

```bash
git add systems/ai-plane/app/documents.py systems/ai-plane/app/main.py \
  systems/ai-plane/migrations/001_ai_plane_control.sql \
  systems/ai-plane/tests/unit/test_documents.py \
  systems/platform/web/lib/knowledge/schema.ts \
  systems/platform/web/lib/knowledge/service.ts \
  systems/platform/web/worker/knowledge-worker.ts \
  systems/platform/web/tests/unit/knowledge-media-types.test.ts
git add -u -- systems/ai-plane/app/office.py systems/ai-plane/app/mineru_compat.py \
  systems/ai-plane/tests/unit/test_office_converter.py \
  systems/ai-plane/tests/unit/test_mineru_compat.py \
  systems/ai-plane/converter/Dockerfile systems/ai-plane/converter/worker.py
git diff --cached --check
git commit -m "feat: parse supported documents directly with MinerU"
```

### Task 4: Build One MinerU Image and Supervise Both GPU Models

**Files:**
- Create: `systems/ai-plane/mineru/inference_supervisor.py`
- Create: `systems/ai-plane/mineru/inference_health.py`
- Create: `systems/ai-plane/mineru/mineru-api.json`
- Create: `systems/ai-plane/tests/unit/test_inference_supervisor.py`
- Delete: `systems/ai-plane/mineru/mineru.json`
- Modify: `systems/ai-plane/mineru/Dockerfile`
- Modify: `systems/ai-plane/mineru/requirements.lock`
- Modify: `systems/ai-plane/models.lock.json`

**Interfaces:**
- Produces: `child_commands(env: Mapping[str, str]) -> tuple[list[str], list[str]]`.
- Produces: `supervise(commands: Sequence[Sequence[str]]) -> int`.
- Produces: readiness marker `/tmp/ai-inference-ready` only after both health probes, MinerU multimodal warm-up, and fixed rerank warm-up succeed.

- [ ] **Step 1: Write failing exact-command and fail-fast tests**

```python
def test_child_commands_are_locked_and_content_logging_is_disabled():
    mineru, reranker = child_commands(valid_env())
    assert mineru == [
        "mineru-openai-server", "--model", "/models/mineru-vlm",
        "--served-model-name", "opendatalab/MinerU2.5-Pro-2605-1.2B",
        "--host", "0.0.0.0", "--port", "30000", "--max-model-len", "8192",
        "--max-num-seqs", "1", "--gpu-memory-utilization", "0.30",
        "--generation-config", "auto", "--no-enable-log-requests",
    ]
    assert reranker == [
        "vllm", "serve", "/models/bge-reranker-v2-m3",
        "--served-model-name", "BAAI/bge-reranker-v2-m3",
        "--runner", "pooling", "--convert", "classify",
        "--host", "0.0.0.0", "--port", "8001",
        "--gpu-memory-utilization", "0.20", "--no-enable-log-requests",
    ]
```

```python
def test_one_child_exit_terminates_sibling_and_returns_failure(fake_processes):
    fake_processes[0].poll.return_value = 17
    assert supervise([["mineru"], ["reranker"]]) == 17
    fake_processes[1].terminate.assert_called_once()
```

- [ ] **Step 2: Run the supervisor test and confirm files are absent**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_inference_supervisor.py -q
```

Expected: FAIL on missing module.

- [ ] **Step 3: Replace the CUDA base with the locked vLLM base and MinerU extras**

Use:

```dockerfile
FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089
ARG AI_PLANE_RELEASE_SHA=unknown
LABEL com.gemastik.project="ai-plane" \
      org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}"
COPY requirements.lock /tmp/mineru-requirements.lock
RUN python3 -m pip install --require-hashes -r /tmp/mineru-requirements.lock
COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py /opt/gemastik/
```

The lock must resolve the equivalent of `mineru[pipeline,vllm]==3.4.4`.
Do not copy model weights into the image.

- [ ] **Step 4: Implement signal-safe PID-1 supervision without a shell**

Use `subprocess.Popen(list_command, start_new_session=True)`, register SIGTERM
and SIGINT handlers, forward the same signal to each child process group, and
wait a bounded ten seconds before sending SIGKILL. If either child exits,
delete the readiness marker, terminate its sibling, and return a non-zero
status. Write the child PIDs atomically to `/tmp/mineru-vlm.pid` and
`/tmp/bge-reranker.pid`; remove both PID files during shutdown.

- [ ] **Step 5: Implement aggregate warm-up and health**

The supervisor must:

1. poll `http://127.0.0.1:30000/health` and `http://127.0.0.1:8001/health`;
2. submit a fixed 1×1 PNG OpenAI chat-completions request to the locked MinerU
   served model;
3. submit `{"model":"BAAI/bge-reranker-v2-m3","query":"izin usaha","documents":["syarat izin usaha","jadwal olahraga"]}` to `/v1/rerank`;
4. require index `0` to rank above index `1` with finite scores; and
5. atomically create `/tmp/ai-inference-ready`.

`inference_health.py` returns zero only when the marker exists, both child PIDs
are alive, and both health endpoints return HTTP 200.

- [ ] **Step 6: Lock the pipeline-only MinerU configuration**

Use:

```json
{
  "models-dir": {
    "pipeline": "/models/pipeline"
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

`1.3.2` is MinerU 3.4.4's model-configuration schema version, not the Python
package version. The API container must not see `/models/mineru-vlm` or the
reranker path.

- [ ] **Step 7: Run unit and image smoke tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_inference_supervisor.py -q
AI_PLANE_RELEASE_SHA="$(git rev-parse HEAD)" docker build \
  -t "gemastik/mineru:$(git rev-parse --short=12 HEAD)" mineru
docker run --rm --entrypoint python3 \
  "gemastik/mineru:$(git rev-parse --short=12 HEAD)" \
  -c "import mineru,vllm; assert mineru.__version__ == '3.4.4'; assert vllm.__version__ == '0.25.1'"
```

Expected: PASS without downloading a model.

- [ ] **Step 8: Commit the shared image runtime**

```bash
git add systems/ai-plane/mineru/Dockerfile \
  systems/ai-plane/mineru/mineru-api.json \
  systems/ai-plane/mineru/inference_supervisor.py \
  systems/ai-plane/mineru/inference_health.py \
  systems/ai-plane/mineru/requirements.lock systems/ai-plane/models.lock.json \
  systems/ai-plane/tests/unit/test_inference_supervisor.py
git add -u -- systems/ai-plane/mineru/mineru.json
git diff --cached --check
git commit -m "feat: supervise MinerU and reranker inference"
```

### Task 5: Reduce Compose to Four Least-Privilege Services

**Files:**
- Modify: `systems/ai-plane/compose.yml`
- Modify: `systems/ai-plane/compose.test.yml`
- Modify: `systems/ai-plane/.env.example`
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py`
- Modify: `scripts/verify-lightrag-cutover.mjs:145-175`

**Interfaces:**
- Produces service DNS `mineru-api:8000`, `ai-inference:30000`, and `ai-inference:8001`.
- Produces networks `storage`, `documents`, and `inference`, all `internal: true`.

- [ ] **Step 1: Replace topology tests with the exact target**

```python
assert set(compose["services"]) == {
    "lightrag-adapter", "lightrag-postgres", "mineru-api", "ai-inference"
}
assert ports == {"lightrag-adapter": ["127.0.0.1:9621:9621"]}
assert "gpus" not in compose["services"]["mineru-api"]
assert compose["services"]["ai-inference"]["gpus"][0]["device_ids"] == ["1"]
assert compose["services"]["mineru-api"]["image"] == compose["services"]["ai-inference"]["image"]
```

Also assert exact network membership and that the API service cannot mount VLM
or reranker weights.

- [ ] **Step 2: Run the Compose profile tests and confirm six-service failure**

```bash
cd systems/ai-plane
python3 -m pytest tests/integration/test_compose_profile.py -q
```

Expected: FAIL with extra evaluator, converter, and standalone reranker names.

- [ ] **Step 3: Define the CPU-only MinerU API service**

Its command is:

```yaml
entrypoint: ["mineru-api"]
command:
  - --host
  - 0.0.0.0
  - --port
  - "8000"
  - --allow-public-http-client
environment:
  MINERU_MODEL_SOURCE: local
  MINERU_TOOLS_CONFIG_JSON: /etc/mineru/mineru-api.json
  MINERU_API_OUTPUT_ROOT: /var/lib/mineru/output
  MINERU_API_TASK_RETENTION_SECONDS: "3600"
  MINERU_API_TASK_CLEANUP_INTERVAL_SECONDS: "300"
  MINERU_API_MAX_CONCURRENT_REQUESTS: "1"
  HF_HUB_OFFLINE: "1"
  TRANSFORMERS_OFFLINE: "1"
```

Mount only the pipeline snapshot read-only and output directory read-write.
Join only `documents` and `inference`.

- [ ] **Step 4: Define the combined inference service**

Use the shared MinerU image, entrypoint
`["python3","/opt/gemastik/inference_supervisor.py"]`, read-only MinerU VLM and
BGE mounts, GPU device `1`, `CUDA_VISIBLE_DEVICES=0` inside the assigned
container, 16 GiB RAM, 2048 PIDs, and no host ports. Join only `inference`.

- [ ] **Step 5: Update adapter dependencies and immutable settings**

Set:

```yaml
MINERU_LOCAL_ENDPOINT: http://mineru-api:8000
MINERU_LOCAL_BACKEND: hybrid-http-client
MINERU_HYBRID_EFFORT: high
MINERU_LOCAL_SERVER_URL: http://ai-inference:30000
MINERU_LOCAL_IMAGE_ANALYSIS: "false"
VLM_PROCESS_ENABLE: "true"
AI_PLANE_RERANK_URL: http://ai-inference:8001/v1/rerank
```

The adapter joins all three networks, PostgreSQL joins only `storage`, and
dependency order is PostgreSQL → ai-inference → mineru-api → adapter.

- [ ] **Step 6: Update the test overlay and environment example**

The test overlay may publish dependency ports on loopback only:

```yaml
services:
  lightrag-postgres:
    ports: ["127.0.0.1:55432:5432"]
  mineru-api:
    ports: ["127.0.0.1:58000:8000"]
  ai-inference:
    ports: ["127.0.0.1:58001:8001", "127.0.0.1:53000:30000"]
```

Production `compose.yml` remains adapter-only.

- [ ] **Step 7: Verify normalized Compose and repository topology**

```bash
cd systems/ai-plane
mkdir -p /tmp/gemastik-ai-plane-compose-check/data/models/mineru-pipeline \
  /tmp/gemastik-ai-plane-compose-check/data/models/mineru-vlm \
  /tmp/gemastik-ai-plane-compose-check/data/models/bge-reranker-v2-m3
AI_PLANE_UID="$(id -u)" AI_PLANE_GID="$(id -g)" \
AI_PLANE_HOME="/tmp/gemastik-ai-plane-compose-check" \
AI_PLANE_RELEASE_SHA="$(git rev-parse HEAD)" \
AI_PLANE_ENV_FILE="tests/fixtures/compose.env" \
docker compose --env-file tests/fixtures/compose.env config --format json \
  > /tmp/ai-plane-compose.json
python3 -m pytest tests/integration/test_compose_profile.py -q
cd ../..
node scripts/verify-compose-paths.mjs /tmp/ai-plane-compose.json
node scripts/verify-lightrag-cutover.mjs
```

Expected: PASS and no production host port other than 9621.

- [ ] **Step 8: Commit the topology**

```bash
git add systems/ai-plane/compose.yml systems/ai-plane/compose.test.yml \
  systems/ai-plane/.env.example systems/ai-plane/tests/integration/test_compose_profile.py \
  scripts/verify-lightrag-cutover.mjs
git diff --cached --check
git commit -m "refactor: reduce AI plane to four services"
```

### Task 6: Make Readiness, Failures, and Stage Telemetry Truthful

**Files:**
- Create: `systems/ai-plane/app/dependencies.py`
- Create: `systems/ai-plane/tests/unit/test_dependencies.py`
- Modify: `systems/ai-plane/app/main.py:60-267`
- Modify: `systems/ai-plane/app/telemetry.py`
- Modify: `systems/ai-plane/app/documents.py`
- Modify: `systems/ai-plane/app/models.py`
- Modify: `systems/ai-plane/tests/contract/test_api.py`
- Modify: `systems/ai-plane/tests/security/test_log_redaction.py`
- Modify: `systems/platform/web/lib/lightrag/contracts.ts:100-120`
- Modify: `systems/platform/web/tests/unit/lightrag-client.test.ts`
- Modify: `contracts/lightrag-adapter-v1.openapi.yaml`

**Interfaces:**
- Produces: `DependencySnapshot` with `postgres`, `ollama`, `mineru_api`, `mineru_vlm`, `reranker`, and `pipeline_profile`.
- Produces: `probe_dependencies(settings, pool, client, lock) -> DependencySnapshot`.
- Produces: `stage_timer(stage: StageName, workspace_key: str)` logging only stage, duration, outcome, model identity, and hashed workspace.

- [ ] **Step 1: Write failing distinct-readiness tests**

```python
async def test_readiness_distinguishes_both_inference_children(runtime_client):
    runtime_client.fail("http://ai-inference:30000/health")
    response = await signed_ready_request(runtime_client.app)
    assert response.status_code == 503
    assert response.json()["dependencies"] == {
        "postgres": "healthy",
        "ollama": "healthy",
        "mineru_api": "healthy",
        "mineru_vlm": "unhealthy",
        "reranker": "healthy",
        "pipeline_profile": "healthy",
    }
```

Add missing-model and digest-mismatch cases that return `not_ready` without
printing model-store paths or response bodies.

- [ ] **Step 2: Write failing content-free telemetry tests**

Capture logs for every stage name:

```python
EXPECTED_STAGES = {
    "upload", "pipeline_ocr", "mineru_vlm", "lightrag_vlm",
    "extract", "embedding", "rerank", "query",
}
assert EXPECTED_STAGES <= observed_stages
assert raw_workspace not in caplog.text
assert document_text not in caplog.text
assert prompt not in caplog.text
```

- [ ] **Step 3: Run readiness and logging tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_dependencies.py \
  tests/contract/test_api.py tests/security/test_log_redaction.py -q
```

Expected: FAIL because current readiness merges the inference states and lacks
pipeline-profile verification.

- [ ] **Step 4: Move startup and readiness probes into `dependencies.py`**

Validate Ollama `/api/tags` against the three active lock entries only:
`gemma4:e4b-it-qat`, `gemma4:e2b-it-bf16`, and `bge-m3:latest`. Do not call an
Ollama mutation endpoint. Probe MinerU API `/health`, MinerU VLM `/health`,
reranker `/health`, and a fixed rerank corpus. Compare the runtime profile hash
with the lock.

- [ ] **Step 5: Separate liveness from readiness**

`GET /health` remains process-only. `GET /ready` returns 503 while models load,
when migrations are absent, when the active index slot is not marked ready, or
when any digest/profile differs. Preserve the v1 response keys; the legacy
`lightragCommit` key returns the immutable LightRAG v1.5.4 tag commit
`9a45b64c2ee25b1d806e90db926a8af37480bb16`. Update the OpenAPI const and the
platform Zod literal without changing the response shape.

- [ ] **Step 6: Add stage timing with safe dimensions**

Use:

```python
def workspace_fingerprint(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()[:16]
```

Log JSON containing only `stage`, `duration_ms`, `outcome`, `model`,
`model_digest`, `workspace_hash`, `queue_depth`, and resource counters. Add
`prompt`, `document`, `image`, `embedding`, `authorization`, `signing`, and
`workspace_key` to the redaction denylist.

- [ ] **Step 7: Run focused and full adapter tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit tests/contract tests/security -q
python3 -m ruff check app tests
```

Expected: PASS with distinct readiness and content-free telemetry.

- [ ] **Step 8: Commit health and observability**

```bash
git add systems/ai-plane/app/dependencies.py systems/ai-plane/app/main.py \
  systems/ai-plane/app/telemetry.py systems/ai-plane/app/documents.py \
  systems/ai-plane/app/models.py systems/ai-plane/tests/unit/test_dependencies.py \
  systems/ai-plane/tests/contract/test_api.py \
  systems/ai-plane/tests/security/test_log_redaction.py \
  contracts/lightrag-adapter-v1.openapi.yaml \
  systems/platform/web/lib/lightrag/contracts.ts \
  systems/platform/web/tests/unit/lightrag-client.test.ts
git diff --cached --check
git commit -m "feat: expose strict AI dependency readiness"
```

### Task 7: Remove the AI-Plane Skill Evaluator and Its Runtime-Only Assets

**Files:**
- Delete: `systems/ai-plane/app/evaluator/`
- Delete: `systems/ai-plane/tests/unit/evaluator/`
- Delete: `systems/ai-plane/tests/integration/test_evaluator_lifecycle.py`
- Delete: `systems/ai-plane/tests/integration/test_evaluator_priority.py`
- Delete: `systems/ai-plane/tests/security/test_candidate_isolation.py`
- Delete: `systems/ai-plane/tests/security/test_evaluator_security.py`
- Delete: `systems/ai-plane/tests/security/test_skill_sandbox.py`
- Delete: `systems/ai-plane/tests/load/evaluator-priority.js`
- Delete: `systems/ai-plane/evaluator.Dockerfile`
- Delete: `systems/ai-plane/sandbox-seccomp.json`
- Delete: `systems/ai-plane/scripts/compile-sandbox-seccomp.py`
- Delete: `docs/operations/agent-skill-evaluation.md`
- Delete: `docs/quality/agent-skill-evaluation-acceptance.md`
- Create: `systems/ai-plane/tests/unit/test_removed_services.py`
- Modify: `systems/ai-plane/migrations/002_model_leases.sql`
- Modify: `systems/ai-plane/pyproject.toml`
- Modify: `systems/ai-plane/requirements.lock`
- Modify: `scripts/verify-compose-paths.mjs`

**Interfaces:**
- Preserves model lease workloads `query` and `ingestion`.
- Removes only the evaluator runtime from the AI-plane release; platform code is not silently redirected to another evaluator endpoint.

- [ ] **Step 1: Add a failing forbidden-artifact test**

```python
FORBIDDEN = [
    "app/evaluator", "evaluator.Dockerfile", "sandbox-seccomp.json",
    "scripts/compile-sandbox-seccomp.py", "tests/unit/evaluator",
]


def test_removed_services_have_no_runtime_artifacts() -> None:
    for relative in FORBIDDEN:
        assert not (ROOT / relative).exists()
    text = "\n".join(
        (ROOT / relative).read_text(errors="ignore")
        for relative in (
            "compose.yml", ".env.example", "pyproject.toml",
            "release/remote-release.sh", "release/verify-release.sh",
        )
    )
    assert "skill-evaluator" not in text
    assert "office-converter" not in text
```

- [ ] **Step 2: Run the test and confirm evaluator assets fail it**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_removed_services.py -q
```

- [ ] **Step 3: Delete evaluator runtime files and evaluator-only tests**

Use `git rm` with the exact paths in this task. Do not delete the historical
design specs. Do not remove unrelated platform skill-management code.

- [ ] **Step 4: Remove evaluator lease semantics and dependencies**

Change the migration checks from:

```sql
workload in ('query','ingestion','evaluation')
```

to:

```sql
workload in ('query','ingestion')
```

Simplify claim priority logic accordingly. Regenerate `requirements.lock` so
packages used only by the evaluator disappear.

- [ ] **Step 5: Make aggregate verification reject the removed service**

Update `scripts/verify-compose-paths.mjs` to report failure if production
Compose service keys contain `skill-evaluator`, `office-converter`, `mineru`,
or `vllm-reranker`, and require the four target service keys instead. Compare
keys for equality so `mineru-api` remains valid.

- [ ] **Step 6: Run static removal and adapter regression tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_removed_services.py \
  tests/unit/test_model_leases.py tests/integration/test_compose_profile.py -q
```

- [ ] **Step 7: Commit runtime removal**

```bash
git add systems/ai-plane/migrations/002_model_leases.sql \
  systems/ai-plane/pyproject.toml systems/ai-plane/requirements.lock \
  systems/ai-plane/tests/unit/test_removed_services.py scripts/verify-compose-paths.mjs
git add -u -- systems/ai-plane/app/evaluator systems/ai-plane/tests/unit/evaluator \
  systems/ai-plane/tests/integration/test_evaluator_lifecycle.py \
  systems/ai-plane/tests/integration/test_evaluator_priority.py \
  systems/ai-plane/tests/security/test_candidate_isolation.py \
  systems/ai-plane/tests/security/test_evaluator_security.py \
  systems/ai-plane/tests/security/test_skill_sandbox.py \
  systems/ai-plane/tests/load/evaluator-priority.js \
  systems/ai-plane/evaluator.Dockerfile systems/ai-plane/sandbox-seccomp.json \
  systems/ai-plane/scripts/compile-sandbox-seccomp.py \
  docs/operations/agent-skill-evaluation.md \
  docs/quality/agent-skill-evaluation-acceptance.md
git diff --cached --check
git commit -m "refactor: remove AI plane evaluator runtime"
```

### Task 8: Add a Reversible Full-Reindex Campaign

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260728090000_lightrag_full_reindex_campaign.sql`
- Create: `systems/platform/web/scripts/reindex-lightrag.ts`
- Create: `systems/platform/web/lib/lightrag/reindex-sources.ts`
- Create: `systems/platform/web/tests/unit/lightrag-reindex-campaign.test.ts`
- Create: `systems/platform/web/tests/unit/lightrag-reindex-sources.test.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts:25-325`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Regenerate: `systems/platform/web/lib/supabase/database.types.ts`

**Interfaces:**
- Produces SQL RPCs:
  - `begin_lightrag_reindex_campaign(expected_pipeline_hash text) -> uuid`
  - `complete_lightrag_reindex_item(campaign_id uuid, item_id uuid, observed_pipeline_hash text) -> void`
  - `fail_lightrag_reindex_item(campaign_id uuid, item_id uuid, failure_code text) -> void`
  - `accept_lightrag_reindex_campaign(campaign_id uuid) -> void`
  - `rollback_lightrag_reindex_campaign(campaign_id uuid) -> void`
- Produces CLI commands:
  - `npm run reindex:lightrag -- inventory`
  - `npm run reindex:lightrag -- begin --pipeline-hash="$PIPELINE_HASH"`
  - `npm run reindex:lightrag -- run --campaign-id="$CAMPAIGN_ID"`
  - `npm run reindex:lightrag -- wait --campaign-id="$CAMPAIGN_ID"`
  - `npm run reindex:lightrag -- accept --campaign-id="$CAMPAIGN_ID"`
  - `npm run reindex:lightrag -- rollback --campaign-id="$CAMPAIGN_ID"`
- Campaign item kinds are exact:
  - `knowledge`: every active source in an active institution;
  - `web_candidate`: every `ready_for_review` web-scrape revision whose
    `expires_at > transaction_timestamp()`; and
  - `attachment`: every attachment in `ready|attached_to_form` whose own
    expiry and parent conversation expiry are both in the future.

- [ ] **Step 1: Write failing migration contract tests**

Assert the SQL:

```typescript
expect(sql).toContain("create table public.lightrag_reindex_campaigns");
expect(sql).toContain("create table public.lightrag_reindex_campaign_items");
expect(sql).toContain("'knowledge', 'web_candidate', 'attachment'");
expect(sql).toContain("begin_lightrag_reindex_campaign");
expect(sql).toContain("complete_lightrag_reindex_item");
expect(sql).toContain("fail_lightrag_reindex_item");
expect(sql).toContain("accept_lightrag_reindex_campaign");
expect(sql).toContain("rollback_lightrag_reindex_campaign");
expect(sql).toContain("grant execute");
expect(sql).not.toContain("anon");
expect(sql).not.toContain("authenticated");
```

Add tests proving `inventory` rejects an active file source with no
`storage_path`, text with no `content_text`, URL with no `source_url`, an
inactive institution, an institution without an active administrator, a live
web candidate whose original storage object is missing or checksum-invalid,
and a retained attachment whose encrypted original cannot be loaded,
authenticated, or checksum-verified. Add a fixture containing one item of each
kind and require `inventory` to report exactly three without printing source
text, URL, storage key, workspace key, document key, or attachment name.

- [ ] **Step 2: Run the campaign tests and confirm missing files**

```bash
cd systems/platform/web
npm test -- --run tests/unit/lightrag-reindex-campaign.test.ts \
  tests/unit/lightrag-reindex-sources.test.ts
```

- [ ] **Step 3: Create the campaign ledger**

The campaign row records `old_pipeline_hash`, `new_pipeline_hash`, status
`preparing|running|ready|accepted|rolled_back|failed`, separate expected counts
for all three item kinds, timestamps, and a JSON failure summary containing
codes and counts only. Each campaign item records:

- `item_kind`, institution, and one opaque source UUID;
- content checksum and old/new pipeline hashes;
- for `knowledge`, old active revision, old serving mapping IDs, new revision,
  and new knowledge job;
- for `web_candidate`, the scrape revision UUID; and
- for `attachment`, the attachment UUID.

Do not store source text, URL, storage keys, filenames, raw workspace keys, raw
document keys, or decrypted bytes in the ledger. Add a unique constraint on
`(campaign_id, item_kind, source_ref)`. Enable RLS, add no browser policies,
revoke public/anon/authenticated access, and grant only service role.

- [ ] **Step 4: Implement atomic begin**

Under one advisory transaction lock:

1. reject another non-terminal campaign;
2. obtain the adapter pipeline hash from the CLI and pass it to the RPC;
3. use one `transaction_timestamp()` cutoff to inventory every eligible item
   of all three kinds;
4. select the lexicographically first active institution administrator as the
   auditable actor for each knowledge source;
5. create one new revision and index job per knowledge source;
6. for a promoted `kind='web'` source, bind the new job to the exact
   `web_scrape_item_revisions` row whose `promoted_revision_id` is the old
   active revision so the worker reads `original_storage_key`, not the current
   URL and not an old parser derivative;
7. snapshot old knowledge active revisions and serving mapping IDs;
8. create queued campaign items for every eligible web candidate and
   attachment;
9. leave old mappings and all source records unchanged until their new item
   completes; and
10. record exact per-kind counts plus their total.

Do not copy or mutate AI-plane vectors or graph rows.

- [ ] **Step 5: Load each original source through a bounded, testable port**

Implement `reindex-sources.ts` with injected Supabase storage, decryption, and
LightRAG client ports:

- Knowledge `file` reloads its original storage object; `text` uses the
  authoritative `content_text`; `url` downloads the URL again through the
  existing validated knowledge ingestion path.
- Promoted knowledge `web` reloads the bound scrape revision's
  `original_storage_key`, validates `raw_checksum` and `byte_size`, and sends
  its recorded media type. It never uses `normalized_storage_key` or
  `derivative_storage_key`.
- `web_candidate` reloads and validates the same original object, then calls
  `ingestCandidate()` so the deterministic candidate workspace/document keys
  remain stable.
- `attachment` downloads its encrypted object from the existing attachment
  bucket, authenticates and decrypts it with `GOV_AGENT_ATTACHMENT_KEY`,
  validates checksum/byte size, then calls `processAttachment()` so the
  deterministic session keys remain stable.

All byte buffers are bounded by the existing 20 MiB limit and zeroed in
`finally` after upload. No source values appear in exceptions or logs. Unit
tests use injected fake storage and prove checksum, AEAD, byte-limit, missing
object, expiration-at-start, and abort failures are fail-closed.

- [ ] **Step 6: Make knowledge reindex jobs source-exact**

Extend the knowledge worker's campaign-job input so a bound promoted web source
must load the scrape original described in Step 5. A missing binding, changed
checksum, missing object, unsupported recorded media type, or ambiguous
promotion fails that campaign item; it must not fall back to live URL
refetching or an old normalized derivative. Regular file, text, and URL
knowledge sources continue through their existing authoritative paths.

- [ ] **Step 7: Make deletion idempotent across a fresh AI database**

In `deleteMappedDocument()`, treat adapter `NOT_FOUND` during deletion as a
successful absence, then complete the platform-side delete job. Other adapter
errors remain failures. Add a unit test showing no broad exception is
swallowed.

- [ ] **Step 8: Implement auxiliary item completion and failure**

`run --campaign-id` claims queued `web_candidate` and `attachment` rows in
bounded batches with `FOR UPDATE SKIP LOCKED`, reingests them from Step 5, and
calls `complete_lightrag_reindex_item`. Completion must re-read the source row,
validate kind, checksum, eligibility at the campaign cutoff, exact observed
pipeline hash, and terminal adapter status before marking the item complete.
For a candidate, atomically replace `web_scrape_item_revisions.pipeline_hash`
with the new hash while preserving the old value in the ledger. An attachment
has no platform pipeline field, so only its ledger row changes.

Failures use a stable allowlisted code through `fail_lightrag_reindex_item`;
never persist raw dependency messages. Claim leases expire and can be resumed
with the same campaign ID. Concurrency is one for auxiliary documents to honor
the ingestion bound.

- [ ] **Step 9: Implement accept and rollback**

`accept` re-inventories against the original transaction cutoff and requires
all expected items still present in the ledger, all items complete, every new
knowledge job completed, every expected knowledge mapping serving, every
knowledge source active revision equal to the campaign's new revision, every
live candidate row carrying the new pipeline hash, and the new pipeline hash on
all campaign items. It then marks old knowledge mappings deleted and makes
rollback unavailable. Items created after maintenance is lifted are outside
the cutoff and already enter the new active index directly.

`rollback` is legal only before acceptance. It restores each source's old
active revision and old mapping states, marks new mappings non-serving, cancels
pending campaign jobs, restores every candidate's old pipeline hash, and marks
the campaign rolled back. Attachment rows require no platform restoration
because their keys and state never changed. The operator restores the old AI
database slot before calling this RPC.

- [ ] **Step 10: Implement a bounded, resumable CLI**

`inventory` performs read-only DB and object-store validation for all three
kinds. Preflight may run it before maintenance for capacity evidence; the
mandatory invocation after `start-candidate` revalidates the exact inputs used
by `begin`. `begin` verifies the adapter's reported hash, starts the ledger, and
returns only the campaign UUID and counts. `run` processes auxiliary rows; the
existing worker processes knowledge rows. `wait` polls all campaign items,
prints counts by kind/state, exits non-zero on any terminal failure, and can be
rerun with the same campaign ID.

Every command prints counts and opaque campaign/item IDs but never source text,
URLs, storage keys, credentials, filenames, raw workspace keys, raw document
keys, or decrypted bytes. A SIGINT leaves leases recoverable and does not
change campaign state to failed.

- [ ] **Step 11: Regenerate database types and run platform tests**

```bash
cd systems/platform/web
npm run supabase:types
npm test -- --run tests/unit/lightrag-reindex-campaign.test.ts \
  tests/unit/lightrag-reindex-sources.test.ts \
  tests/unit/lightrag-lifecycle.test.ts
npm run typecheck
```

If the repository's type-generation command has a different name, use the
existing package script that invokes `supabase gen types`; do not hand-edit the
generated file.

- [ ] **Step 12: Commit the reindex campaign**

```bash
git add systems/platform/web/supabase/migrations/20260728090000_lightrag_full_reindex_campaign.sql \
  systems/platform/web/scripts/reindex-lightrag.ts \
  systems/platform/web/lib/lightrag/reindex-sources.ts \
  systems/platform/web/tests/unit/lightrag-reindex-campaign.test.ts \
  systems/platform/web/tests/unit/lightrag-reindex-sources.test.ts \
  systems/platform/web/package.json systems/platform/web/lib/lightrag/lifecycle.ts \
  systems/platform/web/worker/knowledge-worker.ts \
  systems/platform/web/lib/supabase/database.types.ts
git diff --cached --check
git commit -m "feat: add reversible LightRAG full reindex"
```

### Task 9: Add Candidate Index Slots, Preflight, Verification, and Rollback

**Files:**
- Create: `systems/ai-plane/release/preflight.py`
- Create: `systems/ai-plane/tests/release/test_preflight.py`
- Modify: `systems/ai-plane/release/verify-runtime-models.py`
- Modify: `systems/ai-plane/release/remote-release.sh`
- Modify: `systems/ai-plane/release/verify-release.sh`
- Modify: `systems/ai-plane/tests/release/test_release_scripts.bats`
- Modify: `scripts/ai-plane-release`
- Modify: `systems/ai-plane/compose.yml`

**Interfaces:**
- Produces release commands `preflight`, `start-candidate`, `activate`, `rollback`, and `verify`.
- Produces `record-campaign CAMPAIGN_ID` to bind a platform campaign to the
  already-started candidate release state.
- Uses `AI_PLANE_INDEX_SLOT` as an opaque validated value matching `^[a-f0-9]{40}$`.
- Stores mutable index data under `$AI_PLANE_HOME/data/index-slots/$AI_PLANE_INDEX_SLOT/{postgres,lightrag}`; model stores remain shared and read-only.

- [ ] **Step 1: Write failing preflight and release-state tests**

Cover:

```python
def test_preflight_rejects_insufficient_headroom():
    result = evaluate_headroom(free_bytes=50, required_bytes=100)
    assert result == Failure("DISK_HEADROOM_INSUFFICIENT")


def test_preflight_never_returns_ollama_mutation_actions():
    report = build_report(valid_inputs())
    serialized = json.dumps(report)
    for forbidden in ("ollama pull", "ollama rm", "systemctl", "/api/pull", "/api/delete"):
        assert forbidden not in serialized
```

Bats tests must prove a failed preflight leaves the current symlink and running
stack unchanged, an invalid slot is rejected, and rollback selects the recorded
old slot.

- [ ] **Step 2: Run release tests and confirm commands are missing**

```bash
cd systems/ai-plane
python3 -m pytest tests/release/test_preflight.py -q
bats tests/release/test_release_scripts.bats
```

- [ ] **Step 3: Update runtime model verification for least-privilege stores**

Verify:

- exact active Ollama digests and sizes without requiring qwen or qllama;
- MinerU pipeline snapshot under `data/models/mineru-pipeline`;
- MinerU VLM snapshot under `data/models/mineru-vlm`;
- BGE snapshot under `data/models/bge-reranker-v2-m3`;
- exact immutable revisions and required safetensor/config files; and
- profile parameters from `models.lock.json`.

Do not use `git rev-parse` on a model directory unless that exact store is a
Git checkout; prefer Hugging Face `refs`/`snapshots` metadata and locked paths.

- [ ] **Step 4: Implement preflight as read-only checks**

`preflight.py` emits JSON and fails on:

- missing or wrong model revisions/digests;
- Ollama unreachability or digest drift;
- inability to start both inference children;
- fixed rerank relevance failure;
- MinerU warm-up or hybrid-http-client smoke failure;
- missing original-source inventory evidence;
- fewer free bytes than old index + candidate index + image/build allowance;
- GPU 1 VRAM headroom failure; or
- any unexpected host-published port.

It records CPU, RAM, GPU utilization, VRAM, disk use, cold load latency, warm
latency, and parse latency without changing host services.

- [ ] **Step 5: Parameterize fresh index slots in Compose**

Use bind paths:

```yaml
- "${AI_PLANE_HOME}/data/index-slots/${AI_PLANE_INDEX_SLOT:?required}/postgres:/var/lib/postgresql/data"
- "${AI_PLANE_HOME}/data/index-slots/${AI_PLANE_INDEX_SLOT:?required}/lightrag:/var/lib/lightrag"
```

The release script validates and creates only the exact candidate subpaths.
Never recursively operate on `data/index-slots` without an exact validated
child.

- [ ] **Step 6: Implement candidate and rollback state transitions**

`start-candidate` requires the documented maintenance gate to already be
active, saves a JSON state file containing old release, old slot, candidate
release, candidate slot, and a null campaign ID, starts the four candidate
services, and does not delete the old slot. After `reindex begin` returns,
`record-campaign CAMPAIGN_ID` validates the UUID and atomically binds it to
that state file.

`activate` requires successful reindex wait and acceptance suite, then marks
the candidate active. Traffic resumes only through the separate
`maintenance-off` command. Activation does not accept the reindex campaign or
delete the old slot; both remain rollbackable through the bounded validation
window.

`rollback` stops candidate services, restores the recorded old release and
slot, starts them, waits for readiness, invokes the platform campaign rollback,
and resumes traffic.

- [ ] **Step 7: Rewrite release verification around four services**

Require exactly four running healthy Compose services and three unique
project-owned image IDs. Verify image revision labels for all four containers,
allowing the two MinerU containers to share one image ID. Run model
verification, signed readiness, fixed rerank, representative MinerU parse, and
reference-before-token checks. Delete every evaluator-oriented gate.

- [ ] **Step 8: Run release tests**

```bash
cd systems/ai-plane
python3 -m pytest tests/release/test_preflight.py -q
bats tests/release/test_release_scripts.bats
cd ../..
scripts/ai-plane-release help
```

Expected: PASS, with no command that mutates Ollama.

- [ ] **Step 9: Commit the release workflow**

```bash
git add systems/ai-plane/release/preflight.py \
  systems/ai-plane/release/verify-runtime-models.py \
  systems/ai-plane/release/remote-release.sh \
  systems/ai-plane/release/verify-release.sh \
  systems/ai-plane/tests/release/test_preflight.py \
  systems/ai-plane/tests/release/test_release_scripts.bats \
  systems/ai-plane/compose.yml scripts/ai-plane-release
git diff --cached --check
git commit -m "feat: add safe AI plane cutover workflow"
```

### Task 10: Inventory and Remove Only Confirmed AI-Plane Artifacts

**Files:**
- Create: `systems/ai-plane/release/cleanup.py`
- Create: `systems/ai-plane/tests/release/test_cleanup.py`
- Modify: `systems/ai-plane/release/remote-release.sh`
- Modify: `scripts/ai-plane-release`

**Interfaces:**
- Produces `cleanup.py inventory --root PATH --active-sha SHA -> JSON`.
- Produces `cleanup.py apply --root PATH --inventory FILE --confirm-sha256 DIGEST`.
- Deletes only exact IDs and paths emitted by the matching immutable inventory.

- [ ] **Step 1: Write failing allowlist and confirmation tests**

```python
def test_inventory_excludes_unrelated_and_ollama_artifacts(
    fake_docker: FakeDocker,
    tmp_path: Path,
) -> None:
    report = inventory(
        root=tmp_path,
        active_sha="a" * 40,
        docker=fake_docker,
    )
    serialized = json.dumps(report)
    assert "firecrawl" not in serialized
    assert "supabase" not in serialized
    assert "ollama" not in serialized
    assert all(item["labels"]["com.gemastik.project"] == "ai-plane" for item in report["images"])


def test_apply_requires_exact_inventory_digest(tmp_path):
    with pytest.raises(CleanupRefused, match="confirmation digest"):
        apply_inventory(tmp_path / "inventory.json", "0" * 64)
```

- [ ] **Step 2: Run cleanup tests and confirm module is absent**

```bash
cd systems/ai-plane
python3 -m pytest tests/release/test_cleanup.py -q
```

- [ ] **Step 3: Implement a non-destructive inventory phase**

Inventory only:

- stopped/orphaned containers with Compose project label
  `faishal-gemastik-ai-plane`;
- images with `com.gemastik.project=ai-plane` and release revision unequal to
  the active release;
- the old exact index slot after accepted campaign state;
- evaluator-only and converter-only data directories by exact path;
- expired MinerU output directories older than 3600 seconds;
- cache owned by the dedicated `gemastik-ai-plane` BuildKit builder.

Print IDs, paths, individual sizes, total estimated reclaimed bytes, active
release, and SHA-256 of canonical JSON.

- [ ] **Step 4: Implement exact-target apply**

Re-read current labels and campaign state before each deletion. Refuse if any
target changed, any path escapes the validated AI-plane root, the candidate
campaign is not accepted, or the inventory digest differs. Use explicit image
IDs and absolute child paths. Never construct a Docker prune command.

- [ ] **Step 5: Expose two-step operator commands**

```text
scripts/ai-plane-release cleanup-inventory /tmp/ai-plane-cleanup.json
scripts/ai-plane-release cleanup-apply /tmp/ai-plane-cleanup.json "$INVENTORY_SHA256"
```

The apply command reports each removed target and whether the old index slot
was the final rollback copy.

- [ ] **Step 6: Run cleanup tests including unrelated fixtures**

```bash
cd systems/ai-plane
python3 -m pytest tests/release/test_cleanup.py -q
bats tests/release/test_release_scripts.bats
```

- [ ] **Step 7: Commit scoped cleanup**

```bash
git add systems/ai-plane/release/cleanup.py \
  systems/ai-plane/tests/release/test_cleanup.py \
  systems/ai-plane/release/remote-release.sh scripts/ai-plane-release
git diff --cached --check
git commit -m "feat: add scoped AI plane artifact cleanup"
```

### Task 11: Exercise Every Format, Both VLM Passes, Failure Modes, and Relevance

**Files:**
- Create: `systems/ai-plane/tests/fixtures/multimodal-policy.png`
- Create: `systems/ai-plane/tests/fixtures/multimodal-policy.docx`
- Create: `systems/ai-plane/tests/fixtures/multimodal-policy.pptx`
- Create: `systems/ai-plane/tests/fixtures/multimodal-policy.xlsx`
- Create: `systems/ai-plane/tests/acceptance/test_rerank_relevance.py`
- Create: `systems/ai-plane/tests/failure/test_inference_children.py`
- Modify: `systems/ai-plane/tests/fixtures/build_multimodal_fixture.py`
- Modify: `systems/ai-plane/tests/acceptance/test_multimodal.py`
- Modify: `systems/ai-plane/tests/integration/test_document_pipeline.py`
- Modify: `systems/ai-plane/tests/failure/test_dependency_failures.py`
- Modify: `systems/ai-plane/tests/security/test_log_redaction.py`

**Interfaces:**
- Uses fixed factual content across all format fixtures.
- Acceptance requires telemetry evidence for both `mineru_vlm` and `lightrag_vlm`.

- [ ] **Step 1: Generate deterministic fixtures**

Extend the existing builder to create:

- a scanned PDF with table, formula, and embedded diagram;
- a PNG containing the same policy facts;
- a DOCX with headings, table, equation text, and image;
- a PPTX with text, chart-like shapes, and image; and
- an XLSX with tabular values and formulas.

Set fixed creation timestamps and stable metadata so rebuilding yields the same
SHA-256 files.

- [ ] **Step 2: Parameterize representative ingestion**

```python
@pytest.mark.parametrize(
    ("fixture", "media_type"),
    [
        ("multimodal-policy.pdf", "application/pdf"),
        ("multimodal-policy.png", "image/png"),
        ("multimodal-policy.docx", DOCX_MEDIA_TYPE),
        ("multimodal-policy.pptx", PPTX_MEDIA_TYPE),
        ("multimodal-policy.xlsx", XLSX_MEDIA_TYPE),
    ],
)
async def test_supported_format_is_grounded_and_cited(
    acceptance_client: AcceptanceClient,
    fixture_dir: Path,
    fixture: str,
    media_type: str,
) -> None:
    result = await acceptance_client.ingest_and_query(
        path=fixture_dir / fixture,
        media_type=media_type,
        query="Apa nomor kebijakan dan batas nominal yang tercantum?",
    )
    assert result.document_key in {ref.document_key for ref in result.references}
    assert "GMS-2026-07" in result.answer
    assert "Rp25.000.000" in result.answer
```

For each format, require its document key in references and fixed facts in the
answer.

- [ ] **Step 3: Add explicit double-VLM evidence**

After PDF and image ingestion, query bounded stage telemetry by correlation ID
and assert exactly one or more `mineru_vlm` stages precede one or more
`lightrag_vlm` stages. Assert the active pipeline hash includes
`vlm_process_enable=true`.

- [ ] **Step 4: Add the fixed rerank relevance corpus**

Use Indonesian queries and hard negatives. Require the relevant document index
first, finite scores, stable identity, and no qllama model name in response or
logs.

- [ ] **Step 5: Add child-exit and warm-up failures**

Stop each supervised child independently in the test profile and prove:

- aggregate inference health becomes unhealthy;
- the sibling is terminated;
- adapter readiness becomes 503;
- MinerU work reports `VLM_UNAVAILABLE` or query reports
  `RERANKER_UNAVAILABLE`; and
- Compose restarts one combined stateless container.

- [ ] **Step 6: Add VRAM, storage-restart, and bounded-retry failures**

Start `ai-inference` with a test-only impossible GPU memory profile and prove
it stays unready with `VLM_UNAVAILABLE` without modifying Ollama. Restart
PostgreSQL during one ingestion and prove the operation fails explicitly or
recovers through the existing bounded retry without cross-workspace state.
Interrupt both auxiliary `reindex run` and `reindex wait`, rerun them with the
same campaign ID, and prove they resume all three item kinds without
enqueueing duplicate knowledge revisions or duplicate candidate/attachment
uploads.

- [ ] **Step 7: Add retention-race and SSRF override tests**

Submit a task, copy all required artifacts into LightRAG, advance the cleanup
clock beyond 3600 seconds, run cleanup, and prove indexed references remain.
Send platform metadata containing `backend` and `server_url` keys and require
contract rejection before MinerU receives any request.

- [ ] **Step 8: Run unit/integration acceptance in increasing cost order**

```bash
cd systems/ai-plane
python3 -m pytest tests/unit tests/contract tests/security -q
python3 -m pytest tests/integration -q
AI_PLANE_INTEGRATION=1 python3 -m pytest tests/acceptance tests/failure -q
```

Expected: all tests PASS; live tests may run only after the four services are
ready and warmed.

- [ ] **Step 9: Commit acceptance coverage**

```bash
git add systems/ai-plane/tests/fixtures/build_multimodal_fixture.py \
  systems/ai-plane/tests/fixtures/multimodal-policy.png \
  systems/ai-plane/tests/fixtures/multimodal-policy.docx \
  systems/ai-plane/tests/fixtures/multimodal-policy.pptx \
  systems/ai-plane/tests/fixtures/multimodal-policy.xlsx \
  systems/ai-plane/tests/acceptance/test_rerank_relevance.py \
  systems/ai-plane/tests/acceptance/test_multimodal.py \
  systems/ai-plane/tests/failure/test_inference_children.py \
  systems/ai-plane/tests/failure/test_dependency_failures.py \
  systems/ai-plane/tests/integration/test_document_pipeline.py \
  systems/ai-plane/tests/security/test_log_redaction.py
git diff --cached --check
git commit -m "test: cover optimized LightRAG MinerU pipeline"
```

### Task 12: Rewrite Operations Documentation and Run the Final Release Gate

**Files:**
- Create: `docs/quality/lightrag-mineru-acceptance.md`
- Modify: `docs/operations/lightrag-ai-plane.md`
- Modify: `systems/ai-plane/release/verify-release.sh`
- Modify: `systems/ai-plane/tests/release/test_release_scripts.bats`

**Interfaces:**
- Produces a single operator runbook for preflight, candidate start, full reindex, acceptance, rollback window, acceptance, and cleanup.
- Produces an acceptance evidence document with exact command, timestamp, release SHA, campaign ID, profile hash, result, latency, resource, and disk fields.

- [ ] **Step 1: Add a failing documentation consistency test**

The Bats test must require all target services/models in the runbook and
require the active runtime files to contain none of:

```text
skill-evaluator
office-converter
vllm-reranker
hybrid-auto-engine
qwen3:14b as an active role
docker system prune
ollama pull
ollama rm
systemctl restart ollama
```

The runbook may name these strings only in an explicit “forbidden operations”
section. Extract fenced shell blocks marked `run` and assert none of those
blocks invokes a forbidden command; examples that document prohibitions must
be prose or blocks marked `never-run`.

- [ ] **Step 2: Rewrite the architecture and immutable model sections**

Document four containers, three unique images, GPU 1 assignment, two internal
inference ports, host Ollama boundary, exact role/context table, high effort,
double VLM, retention, network isolation, and the fact that qwen/qllama are
untouched but inactive.

- [ ] **Step 3: Document the exact maintenance sequence**

Use this order:

```text
package
deploy
preflight
maintenance-on
start-candidate
reindex inventory
reindex begin
record-campaign
reindex run
reindex wait
verify
activate
maintenance-off
validation-window
reindex accept
cleanup-inventory
cleanup-apply
```

The rollback section reverses platform campaign state and index slot before
traffic resumes. The campaign remains rollbackable throughout the validation
window; accepting it closes rollback, after which cleanup may remove the old
slot.

- [ ] **Step 4: Document resource and disk evidence**

Record cold load, warm MinerU latency, warm rerank latency, per-format parse
latency, query latency, CPU, RAM, GPU utilization, VRAM, per-kind campaign
counts, candidate index growth, model-store size, image size, and reclaimed
bytes. Reference the design baseline: MinerU warm median 0.602 s and Gemma warm
median 2.113 s for the controlled parsing comparison.

- [ ] **Step 5: Run the complete local release gate**

```bash
git diff --check
cd systems/ai-plane
python3 -m pytest tests/unit tests/contract tests/security tests/integration tests/release -q
python3 -m ruff check app tests release mineru
bats tests/release/test_release_scripts.bats
AI_PLANE_UID="$(id -u)" AI_PLANE_GID="$(id -g)" \
AI_PLANE_HOME="/tmp/gemastik-ai-plane-final-check" \
AI_PLANE_INDEX_SLOT="$(git rev-parse HEAD)" \
AI_PLANE_RELEASE_SHA="$(git rev-parse HEAD)" \
AI_PLANE_ENV_FILE="tests/fixtures/compose.env" \
docker compose --env-file tests/fixtures/compose.env config --quiet
cd ../platform/web
npm test -- --run tests/unit/lightrag-reindex-campaign.test.ts \
  tests/unit/knowledge-media-types.test.ts tests/unit/lightrag-lifecycle.test.ts
npm run typecheck
cd ../../..
node scripts/verify-lightrag-cutover.mjs
```

Expected: every command exits zero.

- [ ] **Step 6: Run the AI-server acceptance gate without changing Ollama**

After a clean package and preflight:

```bash
scripts/ai-plane-release verify
```

Record the four-service list, three image IDs, all locked digests, both
inference child states, representative format results, double-VLM evidence,
fixed rerank result, references-before-token result, resource measurements,
rollback rehearsal, and cleanup inventory in
`docs/quality/lightrag-mineru-acceptance.md`.

- [ ] **Step 7: Verify forbidden operations and stale identities are absent**

```bash
! rg -n "hybrid-auto-engine|_gemastik_fast_effort|force_fast_effort" \
  systems/ai-plane/app systems/ai-plane/compose.yml systems/ai-plane/.env.example
! rg -n "vllm-reranker|office-converter|skill-evaluator" \
  systems/ai-plane/compose.yml systems/ai-plane/.env.example \
  systems/ai-plane/release/remote-release.sh
! rg -n "docker system prune|ollama (pull|rm)|systemctl .*ollama" \
  systems/ai-plane/release scripts/ai-plane-release
```

Expected: all three negated searches exit successfully with no active-runtime
match. Tests and the runbook may still name forbidden operations as negative
assertions.

- [ ] **Step 8: Commit the runbook and acceptance evidence**

```bash
git add docs/operations/lightrag-ai-plane.md \
  docs/quality/lightrag-mineru-acceptance.md \
  systems/ai-plane/release/verify-release.sh \
  systems/ai-plane/tests/release/test_release_scripts.bats
git diff --cached --check
git commit -m "docs: add LightRAG MinerU release runbook"
```

## Final Definition of Done

- The production Compose model contains exactly four healthy containers and
  three unique project-owned images.
- `mineru-api` has no GPU access; both locked vLLM models are healthy under one
  supervised GPU 1 container.
- The adapter reports exact active Ollama digests without issuing any Ollama
  mutation or lifecycle command.
- Every supported binary format is parsed directly by MinerU using
  `hybrid-http-client`, `effort=high`, table/formula enabled, and a 900-second
  cap.
- Telemetry proves MinerU VLM parsing occurs before LightRAG VLM enrichment.
- Every embedding is a finite 1024-vector and every rerank result passes the
  fixed identity, score, order, and relevance contract.
- Every active knowledge source, every live review candidate at the campaign
  cutoff, and every retained queryable attachment at that cutoff is rebuilt
  from its authoritative original into the fresh AI-plane index slot. Every
  knowledge mapping and candidate ledger/hash records the new pipeline hash.
- Rollback was rehearsed before campaign acceptance.
- Cleanup inventory was reviewed and applied only after acceptance, leaving
  the active release, active index slot, shared model stores, unrelated Docker
  projects, source documents, and all Ollama models intact.
