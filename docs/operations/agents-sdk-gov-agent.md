# Agents SDK Gov-Agent Runbook

## Architecture
- `turn-runner.ts` \u2014 per-turn orchestration with maxTurns: 10
- `agent-factory.ts` \u2014 one SDK Agent per turn with knowledge_search, MCP clients
- `gatekeeper.ts` \u2014 deterministic mutation gates (consent \u2192 review \u2192 confirmation)
- `conversation-session.ts` \u2014 SDK Session over agent_messages
- `mutation-dispatch.ts` \u2014 idempotent MCP mutation dispatch (no vault)

## Setup
1. OLLAMA_BASE_URL must point at allowlisted local Ollama host
2. OLLAMA_MODEL/GENERATION_MODEL must be pulled in Ollama
3. GOV_AGENT_VAULT_KEY no longer exists \u2014 remove from deployment secret stores

## Migration
Apply supabase/migrations/20260729120000_agents_sdk_cutover.sql (npx supabase db push --linked)

## Verification
node scripts/verify-agents-sdk-cutover.mjs
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
RUN_OLLAMA_CONTRACT=true npm test -- tests/contract/ollama.test.ts

## Failure matrix
| Condition | Behavior |
|---|---|
| Ollama down/timeout | OLLAMA_UNAVAILABLE (retryable); RunState untouched |
| Read-only MCP failure | tool_status: failed |
| Ambiguous mutation outcome | MUTATION_UNKNOWN + manual follow-up |
| Corrupt snapshot | SNAPSHOT_INVALID; conversation failed |
| MaxTurnsExceededError | fallback message; conversation active |
| ModelRefusalError | agent fallback message |
