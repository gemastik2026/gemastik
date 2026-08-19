# Agents SDK Gov-Agent Runbook

## Architecture
- `turn-runner.ts` \u2014 per-turn orchestration with maxTurns: 10
- `agent-factory.ts` \u2014 one SDK Agent per turn with knowledge_search, MCP clients
- `gatekeeper.ts` \u2014 deterministic mutation gate with one review-summary consent
- MCP validator tools \u2014 compiler-loop validation for every new/changed draft field and
  a final preflight fingerprint before any mutation
- `conversation-session.ts` \u2014 SDK Session over agent_messages
- `mutation-dispatch.ts` \u2014 idempotent MCP mutation dispatch (no vault)

## Agent Skills runtime

This follows the [Agent Skills client implementation guide](https://agentskills.io/client-implementation/adding-skills-support): catalog first, activate instructions on demand, and read bundled resources only when referenced.

Published Skills are loaded as a small, deterministic catalog for every turn.
The initial prompt contains each Skill's name and description only. A model (or
an explicit leading `$skill-name`/`/skill-name` token) must call `activate_skill`
before the full `SKILL.md` body is added to context. Package files other than
`SKILL.md` are exposed through a checksum-verified `read_skill_resource` tool;
the tool accepts only manifest paths for the active `(skill, revision)` pair.

The public catalog contains resource metadata and `skill://skill@revision/path`
locations, never Supabase storage keys. Activation state is capped at 32 entries
and is persisted with the conversation snapshot in the atomic workflow-boundary
RPC. A new turn reconciles that state against the currently published revision,
so unpublishing or revising a Skill cannot leave stale instructions active.

Import compatibility accepts a package containing only `SKILL.md`, the Agent
Skills description limit (1,024 characters), optional `agents/openai.yaml`, and
common unquoted-colon frontmatter scalars. Canonical Studio validation remains
strict; compatibility warnings are retained as diagnostics. No package body is
executed as code.

## Setup
1. OLLAMA_BASE_URL must point at an allowlisted local Ollama host.
2. OLLAMA_MODEL is locked to `gemma4:26b`; confirm that tag is available in Ollama.
3. Text-only SDK requests are bounded through native `/api/chat` with `num_ctx=32768`
   and `num_predict=4096`; image requests stay on `/v1/chat/completions`.
4. The runtime has no model fallback. A missing model or unavailable Ollama must
   surface the existing dependency failure path.
5. GOV_AGENT_VAULT_KEY no longer exists \u2014 remove it from deployment secret stores.

## Migration
Apply these migrations in order:

1. `supabase/migrations/20260729120000_agents_sdk_cutover.sql`
2. `supabase/migrations/20260819120000_gov_agent_skill_activation_state.sql`

Use the repository's normal migration workflow (`npx supabase db push --linked`)
only after confirming the target project and reviewing the SQL. The second
migration adds `skill_state`, expands package limits, and replaces the boundary
RPC with the atomic gate/run/skill-state write.

## Verification
node scripts/verify-agents-sdk-cutover.mjs
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
RUN_OLLAMA_CONTRACT=true npm test -- tests/contract/ollama.test.ts
npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts --project=desktop-chromium

# Hosted Skill/runtime journey (explicitly opt in to a confirmed target)
RUN_PLATFORM_E2E=true SUPABASE_TEST_TARGET_CONFIRMED=true \
RUN_PLATFORM_E2E_CLEANUP=true RUN_GOV_AGENT_SKILL_LIVE_E2E=true \
npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.seed.spec.ts \
  tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts --project=desktop-chromium

## Failure matrix
| Condition | Behavior |
|---|---|
| Ollama down/timeout | OLLAMA_UNAVAILABLE (retryable); RunState untouched |
| Read-only MCP failure | tool_status: failed |
| Ambiguous mutation outcome | MUTATION_UNKNOWN + manual follow-up |
| Corrupt snapshot | SNAPSHOT_INVALID; conversation failed |
| MaxTurnsExceededError | fallback message; conversation active |
| ModelRefusalError | agent fallback message |
