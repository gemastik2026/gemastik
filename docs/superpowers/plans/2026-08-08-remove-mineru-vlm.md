# Remove MinerU VLM Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the AI plane parse with MinerU's pipeline only, remove the MinerU VLM model/runtime, and activate the change without rebuilding the MinerU image.

**Architecture:** `mineru-api` owns the CPU/GPU-free MinerU pipeline and mounts only PDF Extract Kit. `ai-inference` keeps only the BGE reranker on port 8001. The adapter and parse job service use the pipeline client for every MinerU-backed media type; Ollama remains a separate visual-description dependency for knowledge images.

**Tech Stack:** Python 3.13, FastAPI, Pydantic Settings, MinerU 3.4.4, vLLM 0.25.1, Docker Compose, pytest, Ruff, Bash release scripts.

## Global Constraints

- Do not rebuild the existing `gemastik/mineru` image.
- Do not delete the Ollama `gemma4:e4b-it-qat` model; it is separate from MinerU VLM.
- Do not use a VLM/hybrid fallback for PDF or image parsing.
- Delete only the exact remote `data/models/mineru-vlm` directory after cutover verification.
- Do not run broad Docker or filesystem pruning.

---

### Task 1: Lock no-VLM behavior in tests

**Files:**
- Modify: `systems/ai-plane/tests/unit/test_inference_supervisor.py`
- Modify: `systems/ai-plane/tests/unit/test_config.py`
- Modify: `systems/ai-plane/tests/unit/test_dependency_profile.py`
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py`
- Modify: `systems/ai-plane/tests/unit/test_dependencies.py`
- Modify: `systems/ai-plane/tests/contract/test_api.py`

**Interfaces:**
- The supervisor exposes one reranker command and one PID/health endpoint.
- `Settings` defaults to `pipeline`, image analysis false, and VLM process false.
- Readiness dependencies contain `mineru_api`, `reranker`, and no `mineru_vlm`.

- [ ] **Step 1: Replace supervisor tests with the one-child contract.** Assert the exact reranker command, reject VLM environment overrides by absence, require one PID and one health endpoint, and warm up only `/v1/rerank`.
- [ ] **Step 2: Update config and compose tests to assert pipeline-only values.** Assert no VLM mount, no 30000 health check, no hybrid/server environment, and `VLM_PROCESS_ENABLE=false`.
- [ ] **Step 3: Remove VLM readiness assertions and add reranker-only readiness coverage.** Assert a healthy response has no `mineru_vlm` dependency key.
- [ ] **Step 4: Run the targeted tests and confirm they fail for the expected missing implementation behavior.**

Run:

```bash
cd systems/ai-plane
PYTHONPATH=. pytest -q tests/unit/test_inference_supervisor.py tests/unit/test_config.py tests/unit/test_dependency_profile.py tests/integration/test_compose_profile.py tests/unit/test_dependencies.py tests/contract/test_api.py
```

Expected: FAIL because production code still exposes the two-child VLM profile and hybrid settings.

### Task 2: Implement pipeline-only parser and inference supervisor

**Files:**
- Modify: `systems/ai-plane/app/config.py`
- Modify: `systems/ai-plane/app/models.py`
- Modify: `systems/ai-plane/app/main.py`
- Modify: `systems/ai-plane/app/parse_jobs.py`
- Modify: `systems/ai-plane/mineru/inference_supervisor.py`
- Modify: `systems/ai-plane/mineru/inference_health.py`
- Modify: `systems/ai-plane/app/dependencies.py`
- Modify: `systems/ai-plane/patches/lightrag-1.5.4-mineru-http-client.patch`

**Interfaces:**
- `Settings.mineru_local_backend` is `Literal["pipeline"]` with default `"pipeline"`.
- `ParseJobService` invokes `FastMinerUClient` for MinerU-backed media and never invokes a hybrid fallback.
- `inference_supervisor.child_commands(env)` returns a one-element tuple containing the locked reranker command.

- [ ] **Step 1: Change settings and environment propagation to pipeline-only values.** Remove hybrid effort and local VLM server URL fields, set image analysis and VLM process flags false, and update the pipeline hash.
- [ ] **Step 2: Make the LightRAG patch accept pipeline mode without requiring hybrid settings.** Preserve form compatibility but require effort/server URL only for the legacy hybrid backend; pipeline requests send empty values and `image_analysis=false`.
- [ ] **Step 3: Route `main.py` to `FastMinerUClient` for both parser factories and remove the raw hybrid client import.**
- [ ] **Step 4: Delete hybrid fallback branches from `ParseJobService`; pipeline errors propagate as retryable parse failures and empty pipeline output remains a quality-floor failure.
- [ ] **Step 5: Refactor the inference supervisor and health probe to start and check only the reranker.** Remove VLM command construction, model locks, image warmup, PID, and port 30000 references.
- [ ] **Step 6: Remove `mineru_vlm` from dependency snapshots and probes, leaving MinerU API and reranker health checks.
- [ ] **Step 7: Run the targeted tests from Task 1 and the parser/supervisor unit suites; confirm green.**

Run:

```bash
cd systems/ai-plane
PYTHONPATH=. pytest -q tests/unit/test_inference_supervisor.py tests/unit/test_config.py tests/unit/test_dependency_profile.py tests/integration/test_compose_profile.py tests/unit/test_dependencies.py tests/contract/test_api.py tests/unit/test_parse_jobs.py tests/unit/test_fast_mineru.py
ruff check app/config.py app/models.py app/main.py app/parse_jobs.py app/dependencies.py mineru/inference_supervisor.py mineru/inference_health.py
```

### Task 3: Remove the VLM model from release metadata and Compose

**Files:**
- Modify: `systems/ai-plane/compose.yml`
- Modify: `systems/ai-plane/compose.test.yml`
- Modify: `systems/ai-plane/.env.example`
- Modify: `systems/ai-plane/models.lock.json`
- Modify: `systems/ai-plane/release/sync-models.py`
- Modify: `systems/ai-plane/release/preflight.py`
- Modify: `systems/ai-plane/release/verify-runtime-models.py`
- Modify: `systems/ai-plane/release/verify-release.sh`
- Modify: `systems/ai-plane/release/remote-release.sh`

**Interfaces:**
- `ai-inference` mounts only `bge-reranker-v2-m3` and health-checks port 8001.
- `mineru-api` depends only on its document network and pipeline snapshot.
- Release model verification requires only `mineru-pipeline` and `bge-reranker-v2-m3`.

- [ ] **Step 1: Remove the MinerU VLM volume, dependency, and 30000 probe from Compose; set the adapter backend and flags to pipeline/false.**
- [ ] **Step 2: Remove VLM settings from `.env.example`, model lock, model sync, preflight, runtime verification, release verification, and remote setup directory creation.**
- [ ] **Step 3: Update release tests and compose validation fixtures for the new required model set and 8001 endpoint.**
- [ ] **Step 4: Run Compose/config/release tests and `docker compose config -q` with the project fixture.

### Task 4: Package and deploy without rebuilding MinerU

**Files:**
- Generated release archive: `/tmp/ai-plane-<commit>.tar`
- Remote release directory: `$HOME/gemastik-ai-plane/releases/<commit>`

**Interfaces:**
- The new release uses the current commit hash.
- The adapter image may be built from the new source; `gemastik/mineru` is reused by exact tag/layer clone and is never passed to a build command.

- [ ] **Step 1: Commit the source, tests, design, and plan after local verification.**
- [ ] **Step 2: Package `HEAD` with `AI_PLANE_RELEASE_REF=HEAD` and upload/extract it remotely.**
- [ ] **Step 3: Build only `gemastik/lightrag-adapter:<commit>`; create metadata-only release tags for existing MinerU/Postgres images without running their Dockerfiles.**
- [ ] **Step 4: Start the new Compose release with `--no-build --remove-orphans --wait`, then run release verification.
- [ ] **Step 5: Confirm no active container references the old VLM path and remove only `$HOME/gemastik-ai-plane/data/models/mineru-vlm`.
- [ ] **Step 6: Run the repository's release cleanup plan/apply and remove only exact stale project image tags and release directories that are proven inactive.

### Task 5: Final verification

**Files:**
- No source changes.

- [ ] **Step 1: Re-run all AI-plane unit, integration, contract, and release tests.
- [ ] **Step 2: Verify active remote release, Compose service health, model directories, image mounts, and absence of VLM references in running processes.
- [ ] **Step 3: Record the active commit, test counts, service status, and deletion result in the final response.
