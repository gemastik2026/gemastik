# Gov-Agent Ollama Egress and Retryable Dependency Failure Design

**Date:** 2026-08-07
**Status:** Approved

## Goal

Make the Gov-Agent quick-topic flow complete successfully in the deployed environment, including the `Pajak Daerah` card shown in the reported failure. If the AI dependency is unavailable, surface the existing retryable service message instead of the generic internal-error message.

## Evidence and root cause

The browser request reaches the platform API and receives a successful HTTP stream, but the platform logs an Agents SDK `ToolCallError` whose message contains `DEPENDENCY_UNAVAILABLE`. That code originates from the LightRAG adapter when its Ollama dependency probe/query fails. The adapter currently has `extra_hosts: host.docker.internal`, but every attached Compose network is marked `internal: true`; the container therefore has no usable egress route to the host Ollama listener. The wrapped SDK error is then not recognized by the turn runner's connectivity classifier and is converted into `INTERNAL_ERROR`.

## Approved approach

1. Add a dedicated `ollama-egress` Compose network that is explicitly not internal.
2. Attach only `lightrag-adapter` to that network in addition to its existing private storage, documents, and inference networks. Keep the host-gateway mapping and loopback-only published adapter port unchanged.
3. Classify wrapped `DEPENDENCY_UNAVAILABLE` failures in the Gov-Agent turn runner as the existing `OLLAMA_UNAVAILABLE` retryable error. Avoid emitting duplicate error events when the knowledge tool has already emitted that code.
4. Add regression tests for the Compose topology and wrapped dependency failure path.
5. Keep retryable knowledge-dependency failures out of the committed conversation history. The server records the turn as safely failed without committing the optimistic user message; the client rotates the idempotency key only for this safe error before retrying. This prevents duplicate user messages while preserving the existing idempotency protection for unknown or mutation-related failures.
6. Document the network requirement and apply the Compose change to the running AI-plane deployment, then verify readiness, the exact quick-topic interaction, the visible answer, retry behavior, and browser console/network health.

## Invariants

- No public binding is added to the AI-plane adapter or Ollama.
- The storage, document, and inference networks remain internal.
- The egress network is attached only to the adapter; databases, MinerU, and other internal services do not gain the route.
- The user-facing error remains the existing Indonesian retry message and does not expose dependency details.
- The quick-topic prompt is sent once per click and the successful answer is rendered in the existing chat surface.
- A retry after `OLLAMA_UNAVAILABLE` reuses the citizen input at the current conversation version with a new turn key; other retry paths retain their original idempotency key.

## Acceptance criteria

- The Compose profile test proves `ollama-egress` is non-internal and attached to `lightrag-adapter`.
- The turn-runner regression test proves an Agents SDK-wrapped `DEPENDENCY_UNAVAILABLE` produces `OLLAMA_UNAVAILABLE` rather than `INTERNAL_ERROR`.
- The deployed AI-plane `/ready` endpoint reports all dependencies healthy.
- A fresh browser session can open the Gov-Agent dialog, click `Pajak Daerah`, and render an answer without the generic error alert.
- A forced dependency failure renders the retryable message, and retrying after recovery succeeds.
- Targeted tests, type checks, lint/build checks where applicable, and the browser verification complete without new failures.
