# Remove MinerU VLM Runtime Design

## Goal

Run MinerU document and image parsing without MinerU's VLM server or its
`MinerU2.5-Pro-2605-1.2B` snapshot, while preserving the separate Ollama-based
visual-description step used for knowledge images.

## Scope and constraints

- MinerU parsing uses the local pipeline backend and the locked PDF Extract
  Kit snapshot.
- The AI inference container runs only the BGE reranker; no process, port,
  mount, readiness probe, or configuration may reference the MinerU VLM.
- The existing MinerU image is reused; it is not rebuilt for this change.
- The separately configured Ollama model remains available for visual
  descriptions and LightRAG extraction.
- The exact remote model directory `data/models/mineru-vlm` is removed only
  after the new release is active and no container mounts it.

## Architecture

The adapter sends parse requests to `mineru-api`, which runs MinerU's pipeline
backend directly. The adapter no longer requires a hybrid effort or an
inference-server URL. `ai-inference` retains only the reranker endpoint on
port 8001, and readiness checks report MinerU API plus reranker health without
inventing a VLM dependency.

The parser service uses the fast pipeline client for all MinerU-backed media.
PDF fallback remains pipeline-only, so a failed pipeline attempt cannot route
the document back to a hidden VLM/hybrid path.

## Failure handling

- A MinerU pipeline failure is surfaced as the existing retryable parse error;
  no VLM fallback is attempted.
- Readiness is unhealthy if the MinerU API or reranker is unhealthy.
- Release verification checks the pipeline and reranker snapshots and checks
  the 8001 inference endpoint.
- Deployment stops before model deletion if the new compose stack or runtime
  verification fails.

## Acceptance checks

- Unit and integration tests contain no active MinerU VLM command, mount,
  model lock entry, or readiness dependency.
- Local AI-plane tests and compose validation pass.
- The active remote release reports the new revision and all services are
  healthy.
- Remote `mineru-vlm` is absent, while `mineru-pipeline` and
  `bge-reranker-v2-m3` remain available.
