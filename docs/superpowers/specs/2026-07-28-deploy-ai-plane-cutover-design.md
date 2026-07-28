# Design Specification: AI-Plane Deployment & Cutover to AI-Server

- **Date**: 2026-07-28
- **Target Commit**: `6ef70f0` (`main` branch HEAD)
- **Target Server**: `ai-server` (`ssh-ai.ebruar.my.id` via SSH proxy)
- **Status**: Approved

---

## 1. Overview & Objective

The objective of this deployment is to perform a clean, atomic cutover of the `ai-plane` microservices stack to `ai-server`. The target release is built directly from commit `6ef70f0` on the `main` branch, which includes multi-stage Dockerfiles refactoring for AI Plane components.

The release workflow is orchestrating:
1. Local packaging (`scripts/ai-plane-release package`).
2. Remote transport over Cloudflare SSH proxy (`scripts/ai-plane-release deploy`).
3. Automated server preflight checks (`preflight.py`).
4. Candidate container stack build & startup (`docker compose`).
5. Post-deployment verification (`verify-release.sh`).
6. Atomic symlink cutover to the new active release slot.
7. Post-cutover cleanup of old candidate artifacts.

---

## 2. Architecture & Service Scope

The `ai-plane` system on `ai-server` comprises the following microservices:

| Service Name | Container Name | Health Check & Verification Mechanism |
|---|---|---|
| **LightRAG Postgres** | `lightrag-postgres` | PostgreSQL readiness check (`pg_isready`) on database with `age` extension enabled. |
| **AI Inference Engine** | `ai-inference` | HTTP GET `http://127.0.0.1:30000/health` (MinerU VLM + BGE Reranker v2 m3). |
| **MinerU API** | `mineru-api` | HTTP GET `http://127.0.0.1:8000/health` (PDF extraction API). |
| **LightRAG Adapter** | `lightrag-adapter` | HTTP GET `http://127.0.0.1:9621/health` (RAG API Adapter exposed on port 9621). |
| **Firecrawl Module** | 5 container stack (`api`, `worker`, `playwright`, `redis`, `mongo`) | Service health checks across the Firecrawl scraping module (`compose.firecrawl.yml`). |

---

## 3. Workflow & Cutover Execution Steps

### Phase 1: Local Packaging & Manifest Generation
- Command: `./scripts/ai-plane-release package /tmp/ai-plane-6ef70f0.tar`
- Target commit: `6ef70f0` (clean worktree requirement enforced).
- Outputs: Tarball archive containing `systems/ai-plane`, OpenAPI specs, `RELEASE_COMMIT`, and `RELEASE_MANIFEST.sha256`.

### Phase 2: Remote Deployment & Transport
- Command: `./scripts/ai-plane-release deploy /tmp/ai-plane-6ef70f0.tar`
- Transport: Secure `scp` to `ai-server` over SSH proxy (`ai-server`).

### Phase 3: Preflight Validation
- Executed on `ai-server` via `remote-release.sh`:
  - Python runtime & Docker environment checks.
  - Disk space availability for index slots and container layers.
  - Port availability validation.
  - Integrity check of model locks (`models.lock.json`).

### Phase 4: Staging Build & Service Startup
- Build and run candidate container stack using multi-stage Dockerfiles.
- Wait for service dependency health checks to pass (`ai-inference` -> `mineru-api` -> `lightrag-adapter`).

### Phase 5: Post-Deployment Verification
- Run `verify-release.sh` against active HTTP endpoints.
- Confirm all service health states return `200 OK` or healthy condition.

### Phase 6: Atomic Cutover & Cleanup
- Update active release symlink on `ai-server` to point to new candidate directory.
- Run `scripts/ai-plane-release cleanup` to remove old candidate images and containers while retaining persistent data volumes.

---

## 4. Error Handling & Rollback Strategy

1. **Preflight Failure**: If preflight checks fail, execution aborts immediately before any containers are created. Active release is untouched.
2. **Verification Failure (Automatic Abandon)**: If `verify-release.sh` fails, `remote-release.sh abandon` stops the candidate containers, removes candidate artifacts, and preserves current active release.
3. **Emergency Rollback**: If an anomaly is observed post-cutover, executing `./scripts/ai-plane-release rollback <previous_commit_sha>` packages and restores the designated previous commit.

---

## 5. Verification Criteria & Success Metrics

- All containers in `compose.yml` and `compose.firecrawl.yml` achieve `healthy` status.
- `lightrag-adapter` responds with `200 OK` on `http://127.0.0.1:9621/health`.
- `mineru-api` responds with `200 OK` on `http://127.0.0.1:8000/health`.
- `ai-inference` responds with `200 OK` on `http://127.0.0.1:30000/health`.
- `scripts/ai-plane-release status` shows all services running under the new release commit `6ef70f0`.
