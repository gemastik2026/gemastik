# Knowledge Worker Recovery and LightRAG Gemma 26B Design

**Date:** 2026-08-11

**Status:** Approved for specification

## Goal

Restore trustworthy platform health reporting and make the LightRAG AI plane
use `gemma4:26b` for every Ollama-backed LightRAG role. The knowledge worker
must recover jobs whose lease expired, while old terminal failures remain
visible without permanently making a functioning worker appear unhealthy.

## Context and root cause

The platform health page currently marks the knowledge worker as failing when
`knowledge_jobs` contains any row with `status = 'failed'`. This treats old
terminal job history as proof that the worker is currently broken. The live
database also contains a `processing` job whose lease expired days ago, but
the current owner-scoped `claim_knowledge_job` function only claims `pending`
rows, so that work cannot be recovered by the worker.

The platform's AI probe reaches Ollama and finds `gemma4:26b`, but the
LightRAG adapter readiness probe is `not_ready` because its pinned extract and
VLM roles require `gemma4:e4b-it-qat`, which is not available in the current
Ollama runtime. The LightRAG model profile, lock file, startup model probe,
and visual-description fallback must share one `gemma4:26b` profile.

## Design

### Knowledge worker lease recovery

Add an append-only Supabase migration that replaces the current
`public.claim_knowledge_job(text, integer)` implementation. Its candidate
query will accept both:

- `pending` jobs whose `available_at` has arrived; and
- `processing` jobs whose `lease_expires_at` is null or no longer in the past.

The second validation guard will allow an expired `processing` row to be
reclaimed only if it is still expired, available, and below its attempt limit.
The update will assign the new worker lease, increment `attempt`, clear the
previous error, and preserve the existing source/revision locking and
operation eligibility rules. Active leases remain protected by `FOR UPDATE
... SKIP LOCKED` and the lease-owner checks in completion/failure RPCs.

No failed rows will be deleted or mass-retried. Invalid documents and other
terminal failures remain auditable and are only retried through the existing
explicit retry flows.

### Knowledge worker health semantics

Extend the internal knowledge check metadata with:

- `expiredProcessingCount`, computed from `processing` rows with no lease or
  an expired lease;
- `latestFailedAt`, based on the most recent failed job activity.

The query will read `lease_expires_at` in addition to the existing timestamps.
The health service will classify the worker as:

- `stale` when a pending job has waited at least five minutes or a processing
  lease is expired;
- `failing` when the latest failed job is within the five-minute incident
  window and no stale condition has priority; or
- `healthy` when the worker has no current stale condition and no recent
  terminal failure.

The full status counts, including historical `failed` rows, will still be
returned to the management page. The page can therefore show the history
without conflating it with current worker liveness.

### LightRAG model cutover

Use `gemma4:26b` for `extract`, `query`, `keyword`, and `vlm`. Keep role
behavior and resource limits unchanged: extract/VLM remain non-thinking,
query remains thinking-enabled, keyword remains non-thinking, the embedding
model remains `bge-m3`, and the reranker remains
`BAAI/bge-reranker-v2-m3`.

Update all runtime sources of truth:

- `systems/ai-plane/app/config.py` role literals and `ROLE_PROFILE`;
- `systems/ai-plane/app/dependencies.py` required Ollama model probe;
- `systems/ai-plane/app/main.py` startup digest collection;
- `systems/ai-plane/app/visual_description.py` default model;
- `systems/ai-plane/models.lock.json` model digest/size and role profile;
- corresponding Python unit tests and current AI-plane operations guidance.

The locked `gemma4:26b` digest and size will match the model currently
available through the connected AI-plane Ollama endpoint. Existing embedding
and reranker locks are unchanged. The pipeline hash will change naturally
from the updated locked model profile; no destructive reindex or data purge is
part of this change.

### Deployment and verification

The AI-plane source will be packaged through `scripts/ai-plane-release` and,
when the configured `ai-server` SSH target is available, deployed through its
existing verified release workflow. The release must pass its preflight,
startup, and readiness checks before it becomes active. The local platform
will then be checked through the Tailscale tunnel.

The local Supabase migration will be applied through the repository's
migration workflow. Verification will confirm that the previously expired
knowledge job is claimable/recoverable and that no active lease is stolen.

## Error handling and safety

- A failed Supabase health query continues to produce the existing safe
  `failing` projection without exposing database details.
- A missing or malformed timestamp is treated conservatively as stale for a
  pending job, preserving the existing fail-closed behavior.
- A recent failure is determined from bounded metadata only; error payloads
  are never added to the public health response.
- Model readiness remains strict: if any locked model is absent or has a
  digest mismatch, LightRAG stays `not_ready` rather than silently falling
  back to another model.
- No secrets, document content, or raw adapter error bodies are added to
  logs, tests, or health output.

## Testing

Test-first coverage will include:

1. A migration contract assertion that expired `processing` rows are included
   in the claim candidate and allowed through the second validation guard.
2. Health-service unit cases for historical failures, recent failures, stale
   pending jobs, and expired processing leases.
3. AI-plane configuration/dependency tests proving every LightRAG role and
   Ollama readiness probe require `gemma4:26b` with the locked digest.
4. Visual-description client coverage proving its default model is
   `gemma4:26b`.
5. Existing platform and AI-plane unit suites, typecheck/lint, compose
   validation, and live health/readiness checks after deployment.

## Out of scope

- Deleting, rewriting, or bulk retrying historical `failed` jobs.
- Changing the embedding model, vector dimensions, reranker, parser, or
  LightRAG API contract.
- Adding a new worker heartbeat table or redesigning the worker scheduler.
- Changing UI layout or authentication behavior.
