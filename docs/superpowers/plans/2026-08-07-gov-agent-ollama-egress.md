# Gov-Agent Ollama Egress and Retry Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan.

**Goal:** Restore successful Gov-Agent knowledge answers in the deployed platform, including the `Pajak Daerah` quick topic, and make a dependency outage show a safe retryable error that can recover without duplicate messages.

**Architecture:** Give only `lightrag-adapter` a dedicated non-internal Compose egress network to reach host Ollama through the existing host-gateway mapping. Classify both direct and Agents SDK-wrapped `DEPENDENCY_UNAVAILABLE` failures as `OLLAMA_UNAVAILABLE`. For this safe knowledge failure, do not commit the failed boundary; the client retries the same input using the current conversation version and a fresh idempotency key. Preserve existing idempotency behavior for network ambiguity and mutation failures.

**Tech Stack:** Docker Compose, Python/YAML Compose contract tests, Next.js/React/TypeScript, Vitest, Playwright, remote Docker deployment over the existing AI-plane tunnel.

## Global Constraints

- Work only in the isolated `fix/gov-agent-ollama-egress` worktree until final integration.
- Use `apply_patch` for source and documentation edits; do not overwrite unrelated user changes.
- Keep AI-plane storage, documents, and inference networks internal.
- Do not add public bindings, print secrets, or expose dependency details to citizens.
- Run the smallest relevant failing test before each implementation change, then run the broader verification required by the repository.
- Use the existing deployment/release path after inspecting it; do not mutate or delete unrelated remote resources.

---

## Task 1: Add failing regression coverage for the broken topology and failure path

**Files:**
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-client.test.ts` or an appropriate provider test file if existing test seams require it

**Steps:**

1. Extend the Compose contract test to require a non-internal `ollama-egress` network and require only `lightrag-adapter` to join it.
2. Add a turn-runner test where the knowledge tool rejects with `DEPENDENCY_UNAVAILABLE` and the Agents SDK wraps it as a tool failure; assert a retryable `OLLAMA_UNAVAILABLE` event and no throw/internal error. Assert the existing direct model-connectivity behavior remains unchanged.
3. Add a service test for a boundary containing only the safe `OLLAMA_UNAVAILABLE` dependency failure: the turn must finish as failed without committing the failed user message, and the stream must still terminate with the safe error and current snapshot version.
4. Add client/provider coverage for retrying that safe error with a fresh key/current version while preserving the original key for an ambiguous network failure, using the smallest existing test seam.
5. Run the targeted Python and Vitest tests and confirm the new assertions fail for the current implementation.

## Task 2: Implement the AI-plane egress topology

**Files:**
- Modify: `systems/ai-plane/compose.yml`
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py` only if the failing assertion needs a precise contract adjustment
- Modify: `docs/operations/lightrag-ai-plane.md`

**Steps:**

1. Define `ollama-egress` with `internal: false`.
2. Attach `lightrag-adapter` to `ollama-egress` in addition to `storage`, `documents`, and `inference`; leave all other service memberships unchanged.
3. Document that the adapter requires this route to reach host Ollama and that the adapter remains loopback-published and isolated from unrelated services.
4. Run the Compose profile test and inspect the rendered Compose configuration for the expected network membership.

## Task 3: Implement safe dependency classification and retry semantics

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-client.test.ts` or the selected provider seam

**Steps:**

1. Add a narrow classifier for wrapped dependency errors based on the stable `DEPENDENCY_UNAVAILABLE` code/message, alongside the existing connectivity classifier.
2. When the knowledge tool already emitted `OLLAMA_UNAVAILABLE`, avoid a duplicate error event; when the wrapped error reaches the runner, emit that same safe code and return a boundary marked for safe retry.
3. In the service, detect only the safe knowledge-dependency boundary, finish its turn as `failed` with `OLLAMA_UNAVAILABLE`, avoid `commitBoundary`, and send a terminal stream event with the unchanged conversation version.
4. In the provider, rotate the pending turn's key and use the current version only for `OLLAMA_UNAVAILABLE` retries; keep existing idempotency for other failures and clear/reload state after success.
5. Run the targeted unit tests, then the full platform unit suite, typecheck, lint, and production build.

## Task 4: Add exact quick-topic browser regression coverage

**Files:**
- Modify: `systems/platform/web/tests/e2e/gov-agent.spec.ts`

**Steps:**

1. Add a desktop test that opens the Gov-Agent from the normal hero entry, clicks `Pajak Daerah`, and records the turns request body.
2. Assert the exact prompt is sent once, an answer is rendered, the generic `message-error` is absent, and the browser emits no console errors.
3. Keep the existing network-disconnect retry test to cover the unchanged ambiguous-network idempotency path.

## Task 5: Deploy the runtime fix through the existing AI-plane path

**Files/Commands:**
- Inspect: `systems/ai-plane/release/remote-release.sh`, `scripts/ai-plane-release`, and `docs/operations/lightrag-ai-plane.md`
- Deploy: the updated Compose topology to the configured remote AI-plane host

**Steps:**

1. Verify local source, tests, and the rendered Compose file before touching the remote runtime.
2. Use the repository's existing release/deployment mechanism, or the minimal declarative Compose recreation it invokes, to apply the network change to `lightrag-adapter`.
3. Confirm the remote adapter has the egress network, all existing private networks, and no new published port.
4. Query the authenticated `/ready` endpoint through the platform's existing tunnel without printing credentials; require all dependencies healthy.
5. If deployment fails, stop and report the concrete external-state blocker rather than weakening the isolation or changing unrelated services.

## Task 6: Verify end to end and integrate

**Commands:**

1. Run targeted and full verification from Tasks 1–4, including `npm run verify` or the repository-equivalent checks.
2. Run the exact browser regression against the live local platform, capture a screenshot outside the repository, inspect it, and review URL/title, meaningful DOM, console errors/warnings, and request count.
3. Exercise the recovery path by temporarily forcing the known dependency failure only if the existing test/deployment seam supports it safely; otherwise retain the deterministic unit/service proof and verify the live healthy retry path.
4. Review the diff for scope, secrets, public ports, duplicate events, and unrelated changes.
5. Commit implementation changes with focused messages, fast-forward integrate the branch into the main checkout, and rerun a final status/diff check from the integrated checkout.
