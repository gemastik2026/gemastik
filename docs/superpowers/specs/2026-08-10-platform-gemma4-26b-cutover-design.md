# Platform Gemma 4 26B Cutover Design

**Date:** 2026-08-10

## Goal

Replace the locked platform conversation model `gemma4:e2b-it-bf16` with
`gemma4:26b` for Gov Agent and Skill Creator without changing any LightRAG,
embedding, reranking, or document-extraction model.

## Selected Approach

Use a hard cutover that preserves the platform's current single-model contract.
`systems/platform/web/lib/ai/types.ts` remains the source of truth for the
generation-model identity. Environment parsing, runtime requests, health checks,
Compose configuration, persisted skill metadata, UI labels, tests, fixtures, and
current platform operations documentation must agree on `gemma4:26b`.

The cutover does not introduce runtime model selection, per-agent model selection,
or a fallback to `gemma4:e2b-it-bf16`.

## Scope

The change includes:

- the shared `GENERATION_MODEL` constant and literal type;
- the locked `OLLAMA_MODEL` validation and platform Compose values;
- Gov Agent requests through the OpenAI Agents SDK Ollama adapter;
- Skill Creator generation and saved model metadata;
- platform readiness checks and repository Compose verification;
- test fixtures, mock model servers, and assertions that identify the platform
  generation model; and
- current Gov Agent and Skill Creator operations documentation.

The change explicitly excludes:

- `systems/ai-plane/app/config.py` model roles;
- `systems/ai-plane/models.lock.json` and release-model digests;
- LightRAG query, extract, keyword, and VLM roles;
- the `bge-m3` embedding model and its 1024-dimensional contract;
- the `BAAI/bge-reranker-v2-m3` reranker; and
- historical design documents, implementation plans, evidence, and Git history.

## Runtime and Deployment Behavior

Gov Agent and Skill Creator continue to use the existing local Ollama transport.
Text requests continue through the bounded native `/api/chat` bridge, while image
requests continue through Ollama's OpenAI-compatible endpoint. Context and output
limits remain 32,768 and 4,096 tokens respectively unless model smoke testing
proves an incompatibility.

The AI server already contains `gemma4:26b` with Ollama digest
`5571076f3d70` and an installed size of approximately 17 GB. Deployment therefore
does not require downloading or replacing a remote model. Existing
`gemma4:e2b-it-bf16` remains installed because LightRAG independently uses that
tag for query and keyword roles.

If `gemma4:26b` is missing or Ollama is unavailable, existing health and gateway
error paths report the dependency failure. The application must not silently use
another model.

## Compatibility

New platform skill-revision metadata records `gemma4:26b`. Existing records that
name the prior model remain historical metadata and do not select the runtime
model. No database migration is required.

The replacement model must preserve the capabilities currently used by the
application:

- Indonesian text generation;
- function and MCP tool calling;
- structured output used by Skill Creator; and
- image input used by Gov Agent attachments.

## Testing and Verification

Implementation follows test-driven development. Tests are changed first to expect
`gemma4:26b` and must fail against the current production constant before the
runtime configuration is changed.

Verification includes:

1. targeted environment, gateway, health, SDK adapter, and skill-metadata tests;
2. platform type checking and the relevant broader unit/integration suite;
3. root Compose and repository consistency verification;
4. a final scoped search proving active platform generation references use
   `gemma4:26b` while AI-plane references remain unchanged; and
5. read-only AI-server smoke requests for plain text, tool calling, and image
   input using `gemma4:26b`.

## Acceptance Criteria

- Gov Agent and Skill Creator send `gemma4:26b` to Ollama.
- Platform configuration accepts and defaults to exactly `gemma4:26b`.
- Platform health checks require `gemma4:26b`.
- Active platform UI, metadata, fixtures, Compose configuration, verification
  scripts, and current operations documentation identify `gemma4:26b`.
- No runtime fallback to `gemma4:e2b-it-bf16` is added.
- LightRAG and all embedding, reranking, extraction, and VLM model contracts are
  unchanged.
- Automated verification passes and AI-server smoke tests demonstrate text, tool,
  and image compatibility.
