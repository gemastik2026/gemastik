# Enable MinerU Image Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable MinerU image analysis in the normal AI-plane document pipeline and verify the running adapter exposes the new profile.

**Architecture:** The LightRAG adapter continues to use MinerU through the internal `hybrid-http-client` endpoint and the dedicated `ai-inference` MinerU VLM endpoint. The normal knowledge/document path enables MinerU image analysis; the separate chat-fast parser remains a bounded pipeline-only path. Existing LightRAG VLM, table, formula, and model settings remain unchanged.

**Tech Stack:** Python 3.13, Pydantic settings, Docker Compose, MinerU 3.4.4, LightRAG adapter, pytest, curl, SSH release tooling.

## Global Constraints

- Keep `MINERU_LOCAL_BACKEND=hybrid-http-client` and `MINERU_HYBRID_EFFORT=high`.
- Keep `MINERU_ENABLE_TABLE=true`, `MINERU_ENABLE_FORMULA=true`, and `VLM_PROCESS_ENABLE=true`.
- Keep chat-fast `FastMinerUClient` on the pipeline backend with `image_analysis=false`.
- Do not change model identities, inference endpoint boundaries, storage, or document data.
- Deploy only through the checked-in AI-plane release package and verify readiness before claiming completion.

## File Map

- Modify `systems/ai-plane/app/config.py` to make the default normal-pipeline image-analysis setting enabled and include it in the existing pipeline fingerprint.
- Modify `systems/ai-plane/compose.yml` and `systems/ai-plane/.env.example` to pass the enabled setting to the adapter.
- Modify `systems/ai-plane/tests/unit/test_config.py` and `systems/ai-plane/tests/integration/test_compose_profile.py` to lock the behavior.
- Leave `systems/ai-plane/app/fast_mineru.py` and `systems/ai-plane/tests/unit/test_fast_mineru.py` unchanged because chat-fast intentionally disables VLM/image analysis.
- Use `scripts/ai-plane-release` to package and deploy the release, then verify the remote adapter and inference services.

---

### Task 1: Lock the enabled configuration with failing tests

**Files:**
- Modify: `systems/ai-plane/tests/unit/test_config.py`
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py`

**Interfaces:**
- Consumes: `Settings.mineru_local_image_analysis` and the `lightrag-adapter` service environment.
- Produces: Regression assertions requiring `True` in both the parsed settings and Compose contract.

- [ ] **Step 1: Change the unit expectation to the requested behavior**

Change the existing assertion from `settings.mineru_local_image_analysis is False` to `is True`.

- [ ] **Step 2: Add a Compose contract test**

Add a focused test that loads `compose.yml` and asserts:

```python
def test_lightrag_adapter_enables_mineru_image_analysis() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    environment = compose["services"]["lightrag-adapter"]["environment"]
    assert environment["MINERU_LOCAL_IMAGE_ANALYSIS"] == "true"
    assert environment["VLM_PROCESS_ENABLE"] == "true"
```

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
PYTHONPATH=systems/ai-plane pytest systems/ai-plane/tests/unit/test_config.py systems/ai-plane/tests/integration/test_compose_profile.py -q
```

Expected: the settings assertion and the new Compose assertion fail because the checked-in configuration still disables image analysis.

### Task 2: Enable the normal MinerU image-analysis path

**Files:**
- Modify: `systems/ai-plane/app/config.py:99-100`
- Modify: `systems/ai-plane/compose.yml:159`
- Modify: `systems/ai-plane/.env.example:20`

**Interfaces:**
- Consumes: the existing `MINERU_LOCAL_SERVER_URL=http://ai-inference:30000` endpoint and pipeline fingerprint generation.
- Produces: `Settings().mineru_local_image_analysis is True` and adapter runtime environment `MINERU_LOCAL_IMAGE_ANALYSIS=true`.

- [ ] **Step 1: Set the Settings default to true**

Change the Pydantic field default in `app/config.py` from `False` to `True`. Keep the alias `MINERU_LOCAL_IMAGE_ANALYSIS` and the existing boolean parser.

- [ ] **Step 2: Set the Compose value to true**

Change the `lightrag-adapter.environment` value in `compose.yml` from the string `"false"` to `"true"`.

- [ ] **Step 3: Update the example environment**

Change `MINERU_LOCAL_IMAGE_ANALYSIS=false` to `MINERU_LOCAL_IMAGE_ANALYSIS=true` in `.env.example`.

- [ ] **Step 4: Run the focused tests and verify GREEN**

Run the same pytest command from Task 1. Expected: all configuration and Compose tests pass.

### Task 3: Run repository-level verification and package the release

**Files:**
- No additional source files; use the files from Tasks 1–2.

- [ ] **Step 1: Validate Compose interpolation**

Run:

```bash
./scripts/verify-compose.sh
```

Expected: all Compose validation commands exit zero.

- [ ] **Step 2: Run all AI-plane unit tests**

Run:

```bash
PYTHONPATH=systems/ai-plane pytest systems/ai-plane/tests/unit -q
```

Expected: zero failed tests. The chat-fast test must continue asserting `image_analysis=false`.

- [ ] **Step 3: Package the current commit**

Run:

```bash
./scripts/ai-plane-release package --output /tmp/gemastik-ai-plane-image-analysis.tar
```

Expected: a release archive containing the checked-in AI-plane files and manifest.

### Task 4: Deploy and verify the active AI plane

**Files:**
- No source changes; remote runtime state is updated through the release tool.

- [ ] **Step 1: Deploy the release archive**

Run:

```bash
./scripts/ai-plane-release deploy /tmp/gemastik-ai-plane-image-analysis.tar
```

Expected: remote preflight, build, startup, and release verification complete successfully.

- [ ] **Step 2: Verify active service status**

Run:

```bash
./scripts/ai-plane-release verify
```

Expected: adapter, MinerU API, and AI inference health checks pass.

- [ ] **Step 3: Verify the readiness profile**

Query the active adapter `/ready` endpoint and confirm the returned pipeline profile has image analysis enabled, MinerU healthy, and VLM healthy. Confirm the reported pipeline hash differs from the previous disabled-image-analysis hash and is accepted by the adapter.

- [ ] **Step 4: Run a supported visual-document smoke test**

Use the existing multimodal acceptance fixture through the adapter and confirm it reaches `processed` with the new pipeline hash. Do not re-scrape the HTML PPID page because that path does not use MinerU.

- [ ] **Step 5: Commit the implementation**

Run:

```bash
git add systems/ai-plane/app/config.py systems/ai-plane/compose.yml systems/ai-plane/.env.example systems/ai-plane/tests/unit/test_config.py systems/ai-plane/tests/integration/test_compose_profile.py
git commit -m "feat: enable MinerU image analysis"
```

