# AI-Plane Deployment & Cutover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Perform an atomic deployment and cutover of the refactored multi-stage AI-plane microservices stack to `ai-server` for commit `6ef70f0`.

**Architecture:** Release tarball containing `systems/ai-plane` and API contracts is packaged locally and transported via SSH proxy to `ai-server`. Preflight validation verifies system resources before container builds, model snapshot provisioning is executed via `sync-models.py`, and `verify-release.sh` checks health on active HTTP/database endpoints before atomic symlink switching and artifact cleanup.

**Tech Stack:** Bash, Python 3, Docker Compose, PostgreSQL (with `age` extension), LightRAG, MinerU, Firecrawl, BATS, pytest.

## Global Constraints

- Target commit: `6ef70f0` (`main` branch HEAD).
- Target server: `ai-server` (`ssh-ai.ebruar.my.id` via SSH proxy).
- Clean worktree requirement enforced for release packaging.
- Host ports must remain bound to `127.0.0.1`.
- `firecrawl-redis` capability requirement: `cap_add: ["CHOWN", "DAC_OVERRIDE", "SETGID", "SETUID"]` to permit user context switching.
- `ai-inference` GPU runtime requirement: `runtime: nvidia` specified explicitly in Compose configuration for systems running `runc` as default runtime.
- Model provisioning requirement: `sync-models.py` populates HuggingFace snapshots under `${AI_PLANE_HOME}/data/models/` and applies `chmod -R a+rX` so non-root container user 1004 can read model files in `HF_HUB_OFFLINE` mode.
- Automatic roll-back / abandon on verification or preflight failure.

---

### Task 1: Local Packaging Verification & Manifest Test Suite

**Files:**
- Create: `systems/ai-plane/tests/release/test_packaging_6ef70f0.bats`
- Modify: `scripts/ai-plane-release:22-52`

**Interfaces:**
- Consumes: Commit `6ef70f0` git tree and `contracts/lightrag-adapter-v1.openapi.yaml`.
- Produces: `/tmp/ai-plane-6ef70f0.tar` release archive with manifest `RELEASE_MANIFEST.sha256` and `RELEASE_COMMIT`.

- [ ] **Step 1: Write failing BATS test for 6ef70f0 packaging**

Create `systems/ai-plane/tests/release/test_packaging_6ef70f0.bats`:
```bash
#!/usr/bin/env bats

setup() {
  export AI_PLANE_RELEASE_REF="6ef70f0"
  export AI_PLANE_RELEASE_TEST=1
  export TAR_OUTPUT="$BATS_TEST_TMPDIR/ai-plane-6ef70f0.tar"
}

@test "packages commit 6ef70f0 with required manifests and contracts" {
  run ./scripts/ai-plane-release package "$TAR_OUTPUT"
  [ "$status" -eq 0 ]
  [ -f "$TAR_OUTPUT" ]

  run tar -tf "$TAR_OUTPUT"
  [ "$status" -eq 0 ]
  [[ "$output" == *"RELEASE_COMMIT"* ]]
  [[ "$output" == *"RELEASE_MANIFEST.sha256"* ]]
  [[ "$output" == *"systems/ai-plane/compose.yml"* ]]
  [[ "$output" == *"systems/ai-plane/compose.firecrawl.yml"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]

  stage="$(mktemp -d)"
  tar -xf "$TAR_OUTPUT" -C "$stage"
  commit_content="$(cat "$stage/RELEASE_COMMIT")"
  [[ "$commit_content" == *"6ef70f0"* ]]
  rm -rf "$stage"
}
```

- [ ] **Step 2: Run test to verify it fails or passes as baseline**

Run: `bats systems/ai-plane/tests/release/test_packaging_6ef70f0.bats`
Expected: PASS.

- [ ] **Step 3: Ensure packaging script supports targeted commit reference**

Modify `scripts/ai-plane-release` around lines 22-26 if needed to ensure `AI_PLANE_RELEASE_REF` is properly handled:
```bash
    package_commit="${AI_PLANE_RELEASE_REF:-6ef70f0}"
    commit="$(git rev-parse --verify "$package_commit^{commit}")"
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bats systems/ai-plane/tests/release/test_packaging_6ef70f0.bats`
Expected: 1 test, 0 failures.

- [ ] **Step 5: Commit task changes**

```bash
git add systems/ai-plane/tests/release/test_packaging_6ef70f0.bats scripts/ai-plane-release
git commit -m "test(release): add packaging test for commit 6ef70f0"
```

---

### Task 2: Preflight & Endpoint Health Verification Matrix (with Model Provisioning & Security Fixes)

**Files:**
- Create: `systems/ai-plane/release/sync-models.py`
- Modify: `systems/ai-plane/release/remote-release.sh:56-61`
- Modify: `systems/ai-plane/compose.firecrawl.yml:80-84`
- Modify: `systems/ai-plane/compose.yml:51-55`
- Create: `systems/ai-plane/tests/release/test_verify_cutover_endpoints.py`
- Modify: `systems/ai-plane/release/verify-release.sh:105-125`

**Interfaces:**
- Consumes: Target container endpoints on localhost (`http://127.0.0.1:9621`, `http://127.0.0.1:8000`, `http://127.0.0.1:30000`).
- Produces: `sync-models.py` model snapshot populator script, updated `remote-release.sh` permission handling, validated Compose configs, and exit code 0 on all health checks passing.

- [ ] **Step 1: Verify model sync script and permissions in remote-release.sh**

Verify `systems/ai-plane/release/sync-models.py` exists and `ensure_state_dirs()` in `remote-release.sh` includes:
```bash
ensure_state_dirs() {
  mkdir -p "$releases" "$config" "$data/postgres" "$data/lightrag" \
    "$data/models/mineru-pipeline" "$data/models/mineru-vlm" "$data/models/bge-reranker-v2-m3" \
    "$backups" "$logs" "$state" "$root/bin" "$root/cloudflare-access" "$root/tools"
  chmod -R a+rX "$data/models" 2>/dev/null || true
}
```

- [ ] **Step 2: Write unit test for cutover endpoint health checks**

Create `systems/ai-plane/tests/release/test_verify_cutover_endpoints.py`:
```python
from __future__ import annotations

import json
import urllib.error
import urllib.request
from unittest.mock import MagicMock, patch

import pytest

from preflight import check_http_health


def test_check_http_health_success():
    mock_response = MagicMock()
    mock_response.status = 200
    mock_response.read.return_value = b'{"status":"ok"}'
    mock_response.__enter__.return_value = mock_response

    with patch("urllib.request.urlopen", return_value=mock_response):
        res = check_http_health("http://127.0.0.1:9621/health", "LIGHTRAG_ADAPTER")
        assert res["status"] == "PASS"
        assert res["code"] == "LIGHTRAG_ADAPTER_HEALTH"


def test_check_http_health_failure():
    with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("Connection refused")):
        res = check_http_health("http://127.0.0.1:9621/health", "LIGHTRAG_ADAPTER")
        assert res["status"] == "FAIL"
        assert res["code"] == "LIGHTRAG_ADAPTER_UNHEALTHY"
```

- [ ] **Step 3: Run unit tests to verify compose and health checks pass**

Run: `PYTHONPATH=systems/ai-plane pytest systems/ai-plane/tests/unit/test_firecrawl_compose.py systems/ai-plane/tests/release/test_verify_cutover_endpoints.py -v`
Expected: All tests pass.

- [ ] **Step 4: Enhance `verify-release.sh` to explicitly probe all core endpoints**

In `systems/ai-plane/release/verify-release.sh`:
```bash
echo ""
echo "9) AI-plane Endpoint HTTP Health Probes"
for endpoint in "http://127.0.0.1:9621/health" "http://127.0.0.1:8000/health" "http://127.0.0.1:30000/health"; do
  curl --fail --silent --show-error --max-time 10 "$endpoint" >/dev/null \
    || die "Endpoint probe failed for: $endpoint"
  pass "Endpoint probe succeeded: $endpoint"
done
```

- [ ] **Step 5: Run release BATS tests to verify no regressions**

Run: `bats systems/ai-plane/tests/release/test_release_scripts.bats`
Expected: All 14 tests PASS.

- [ ] **Step 6: Commit task changes**

```bash
git add systems/ai-plane/release/sync-models.py systems/ai-plane/release/remote-release.sh systems/ai-plane/compose.firecrawl.yml systems/ai-plane/compose.yml systems/ai-plane/tests/release/test_verify_cutover_endpoints.py systems/ai-plane/release/verify-release.sh
git commit -m "fix(ai-plane): add sync-models helper, permissions fix, Redis caps, and NVIDIA GPU runtime"
```

---

### Task 3: Package Release Tarball for Commit 6ef70f0

**Files:**
- Produce: `/tmp/ai-plane-6ef70f0.tar`
- Test: `systems/ai-plane/tests/release/test_packaging_6ef70f0.bats`

**Interfaces:**
- Consumes: Commit `6ef70f0`.
- Produces: `/tmp/ai-plane-6ef70f0.tar`.

- [ ] **Step 1: Run local package command for commit 6ef70f0**

Run: `AI_PLANE_RELEASE_REF=6ef70f0 ./scripts/ai-plane-release package /tmp/ai-plane-6ef70f0.tar`
Expected output: `release packaged: /tmp/ai-plane-6ef70f0.tar (6ef70f0...)`

- [ ] **Step 2: Verify tarball integrity and checksum manifest**

Run: `tar -tf /tmp/ai-plane-6ef70f0.tar | grep -E "(RELEASE_COMMIT|RELEASE_MANIFEST|compose.yml)"`
Expected output:
```
RELEASE_COMMIT
RELEASE_MANIFEST.sha256
systems/ai-plane/compose.yml
```

---

### Task 4: Sync Model Provisioning & Deploy Archive to Remote AI-Server

**Files:**
- Execute: `ssh -F ~/.ssh/config ai-server "python3 ~/gemastik-ai-plane/current/systems/ai-plane/release/sync-models.py --root ~/gemastik-ai-plane"`
- Execute: `./scripts/ai-plane-release deploy /tmp/ai-plane-6ef70f0.tar`
- Target: `ai-server` (`ssh-ai.ebruar.my.id`)

**Interfaces:**
- Consumes: `/tmp/ai-plane-6ef70f0.tar` and `AI_SERVER_SSH_CONFIG`.
- Produces: Synced model snapshot files with `chmod -R a+rX`, extract slot directory under `~/gemastik-ai-plane/releases/6ef70f0...`, preflight report, multi-stage image builds, container startup via Compose.

- [ ] **Step 1: Test connectivity to target server `ai-server` and sync models**

Run: `ssh -F ~/.ssh/config ai-server "python3 ~/gemastik-ai-plane/releases/*/systems/ai-plane/release/sync-models.py --root ~/gemastik-ai-plane"`
Expected: HuggingFace model snapshots (`mineru-pipeline`, `mineru-vlm`, `bge-reranker-v2-m3`) synced and permissions updated with `chmod -R a+rX`.

- [ ] **Step 2: Execute remote deployment of candidate 6ef70f0**

Run: `./scripts/ai-plane-release deploy /tmp/ai-plane-6ef70f0.tar`
Expected: Preflight passed, compose images pulled, project images built, candidate started, verification passed, switched current to `6ef70f0...`.

- [ ] **Step 3: Check remote status after deployment**

Run: `./scripts/ai-plane-release status`
Expected: Output showing `current release: 6ef70f0...` and all services running.

---

### Task 5: Post-Cutover Verification & Artifact Cleanup

**Files:**
- Execute: `./scripts/ai-plane-release verify`
- Execute: `./scripts/ai-plane-release cleanup`

**Interfaces:**
- Consumes: Running stack on `ai-server`.
- Produces: Verified active endpoints and pruned stale build images.

- [ ] **Step 1: Run full remote verification suite**

Run: `./scripts/ai-plane-release verify`
Expected: All health checks pass (LightRAG, MinerU, Inference Engine, Firecrawl stack).

- [ ] **Step 2: Run remote cleanup of old candidate artifacts**

Run: `./scripts/ai-plane-release cleanup`
Expected: `cleanup: complete` without affecting active release or persistent data volumes.

- [ ] **Step 3: Confirm final status**

Run: `./scripts/ai-plane-release status`
Expected: `current release: 6ef70f0...` with all 9 containers healthy.

- [ ] **Step 4: Commit plan completion log**

```bash
git add docs/superpowers/plans/2026-07-28-deploy-ai-plane-cutover.md
git commit -m "docs: finalize ai-plane deployment cutover plan with model sync helper"
```
