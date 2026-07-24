# Platform Gemma Model Cutover Design

**Date:** 2026-07-25

## Goal

Replace the platform generation model `qwen3:14b` with `gemma4:31b` everywhere the active platform identifies, validates, invokes, displays, tests, or documents that model.

This is a hard cutover. It does not add compatibility for persisted platform snapshots that still contain `qwen3:14b`.

## Scope

The change covers active platform files under `systems/platform`, the root platform environment example, and current platform operations documentation. It includes:

- the generation-model constant and Ollama request payload;
- server environment validation and defaults;
- production and development Compose defaults;
- agent snapshot types, schemas, creation, and validation;
- sandbox prompts, traces, and runtime metadata;
- skill-generation model metadata;
- UI labels and locked-model displays;
- automated tests, mock servers, and fixtures; and
- operator instructions that name the required platform model.

The change does not replace:

- LightRAG's `qwen3:8b` keyword model;
- the `nomic-embed-text` platform embedding model;
- historical design specifications, plans, or Git history; or
- unrelated example model names used only to exercise sanitization or generic behavior.

## Architecture and Data Flow

`gemma4:31b` becomes the platform's single locked generation-model identity. Environment parsing, health checks, the AI gateway, newly created agent snapshots, sandbox execution metadata, and the management UI must agree on that exact Ollama tag.

At runtime:

1. Platform configuration accepts and defaults to `gemma4:31b`.
2. Health checks require `gemma4:31b` to be present in Ollama.
3. Generation requests send `model: "gemma4:31b"` to `/api/generate`.
4. New snapshots and execution traces record `gemma4:31b`.
5. UI and operator documentation display the same identity.

LightRAG continues using its independently configured model profile, including `qwen3:8b` for keyword extraction.

## Compatibility and Failure Behavior

The existing snapshot schema versions will change their model literal from `qwen3:14b` to `gemma4:31b`. Persisted snapshots that contain the old Qwen value will fail existing snapshot validation paths. This consequence is accepted as part of the selected hard-cutover approach; no migration or dual-model parser will be introduced.

If Ollama does not have `gemma4:31b`, the existing health and gateway error paths will report the model as missing or unavailable. No fallback to Qwen is allowed.

## Testing

Tests will be updated before production code to require:

- `gemma4:31b` in generation requests and locked model constants;
- environment and Compose defaults of `gemma4:31b`;
- snapshot creation and validation with `gemma4:31b`;
- rejection of the former `qwen3:14b` snapshot identity where relevant;
- Gemma model labels in the UI, sandbox prompt, and execution metadata; and
- preservation of LightRAG's separate `qwen3:8b` keyword role.

After targeted tests pass, the platform unit and integration suites, type checking, and repository verification scripts relevant to model/config consistency will run. A final search will confirm that remaining Qwen references are limited to the explicitly excluded LightRAG role or historical artifacts.

## Acceptance Criteria

- Every active platform-generation model reference is `gemma4:31b`.
- Ollama generation requests use `gemma4:31b`.
- Platform configuration rejects a non-Gemma generation-model value.
- New agent snapshots and sandbox metadata identify `gemma4:31b`.
- UI and current operator documentation identify `gemma4:31b`.
- LightRAG's `qwen3:8b` keyword role and platform embeddings are unchanged.
- Relevant automated checks pass.
