# LightRAG / MinerU Optimization — Acceptance Evidence

> Populated by running the AI-server acceptance gate after a clean package
> and preflight on the production AI server.

## Gate Results

| Check | Result | Timestamp |
|---|---|---|
| `scripts/ai-plane-release package` | | |
| `scripts/ai-plane-release deploy` | | |
| `remote-release.sh preflight` | | |
| `scripts/ai-plane-release verify` (4 services) | | |
| 3 unique image IDs | | |
| All locked digests verified | | |

## Inference Children

| Child | Health | GPU |
|---|---|---|
| MinerU VLM (:30000) | | GPU 1 |
| vLLM reranker (:8001) | | GPU 1 |

## Format Parse Latency (MinerU hybrid-http, effort=high)

| Format | Cold (s) | Warm median (s) | Design baseline |
|---|---|---|---|
| PDF | | 0.602 | MinerU warm median 0.602 s |
| PNG | | | |
| DOCX | | | |
| PPTX | | | |
| XLSX | | | |

## Rerank

| Check | Result |
|---|---|
| Fixed model | BAAI/bge-reranker-v2-m3 |
| Score finite | |
| Order correct | |
| Relevance > 0 | |

## Resource Measurements

| Metric | Value |
|---|---|
| CPU (idle) | |
| RAM (total / used) | |
| GPU utilization | |
| VRAM (used / total) | |
| MinerU VLM VRAM | |
| vLLM reranker VRAM | |

## Reindex Campaign

| Metric | Value |
|---|---|
| Campaign ID | |
| Sources rebuilt | |
| Candidates rebuilt | |
| Attachments rebuilt | |
| Candidate index growth | |
| Pipeline hash | |
| Release SHA | |

## Model and Store Sizes

| Artifact | Size |
|---|---|
| Model store total | |
| MinerU pipeline snapshot | |
| MinerU VLM snapshot | |
| bge-reranker-v2-m3 | |
| Image size (adapter) | |
| Image size (postgres) | |
| Image size (mineru) | |

## Cleanup

| Check | Result |
|---|---|
| `cleanup-inventory` exits zero | |
| Orphan slots found | |
| Stale releases found | |
| Model stores intact | |
| Ollama models untouched | |

## References-before-token

| Check | Result |
|---|---|
| No sensitive data in logs | |

## Forbidden Operations Verification

```bash
! rg -n "hybrid-auto-engine|_gemastik_fast_effort|force_fast_effort" \
  systems/ai-plane/app systems/ai-plane/compose.yml systems/ai-plane/.env.example
```

```bash
! rg -n "vllm-reranker|office-converter|skill-evaluator" \
  systems/ai-plane/compose.yml systems/ai-plane/.env.example \
  systems/ai-plane/release/remote-release.sh
```

```bash
! rg -n "docker system prune|ollama (pull|rm)|systemctl .*ollama" \
  systems/ai-plane/release/remote-release.sh \
  systems/ai-plane/release/verify-release.sh \
  scripts/ai-plane-release
```

| Check | Result |
|---|---|
| No stale engine names in compose | |
| No stale service names in runtime | |
| No mutation commands in automation | |

## Rollback Rehearsal

| Step | Result |
|---|---|
| `remote-release.sh reindex reject <campaign-id>` | |
| `remote-release.sh rollback-slot <previous-slot>` | |
| `remote-release.sh maintenance-off` | |
| Verification after rollback | |

---
*Recorded: YYYY-MM-DD HH:MM UTC · Release SHA: `<sha>`*
