# Skill Creator AI-plane E2E acceptance

Recorded 2026-08-16 (Asia/Jakarta) against the local Compose deployment with
`SKILL_CREATOR_ENABLED=true`.

| Gate | Evidence | Result |
| --- | --- | --- |
| Browser route | `playwright-cli -s=skill-creator-live3` at `/platform/skills/new` | Pass |
| AI plane | `ai-plane-tunnel:11434/api/tags` includes `gemma4:26b`; `ai-plane-tunnel:19621/health` returns `{"status":"alive"}` | Pass |
| First AI action | Response request 18 starts with `activity_started` for `exec_shell` | Pass |
| Workspace promotion | `working_files_changed`: version 2; paths `SKILL.md`, `agents/openai.yaml`; `exitCode: 0`; `promoted: true` | Pass |
| Official toolkit validation | `run_validation`: `status: valid`, `errorCount: 0`, `warningCount: 0` | Pass |
| Terminal readiness | `ready` event followed by `operation_completed`: `continue: false`, `workspaceVersion: 2` | Pass |
| UI receipt | Playwright snapshot shows a friendly Skill summary, validation status, and passing-case count; no serialized tool JSON | Pass |

## Quality-loop PPID gate

The required live acceptance is `tests/e2e/skill-creator-ppid-live.spec.ts` with
`playwright.live.config.ts`. It creates a unique PPID institution, signs in as
that institution admin, and uses the real AI-plane endpoint. The test does not
start or intercept `creator-model-server.ts`; it waits for
`test_cases_defined`, fresh valid `validation_result`, complete
`evaluation_result` coverage, `ready`, and `operation_completed.continue=false`.
If `RUN_PLATFORM_LIVE_E2E=true` is set and this gate cannot reach the live
AI-plane, the release is not accepted.

The redacted NDJSON response was captured at
`.playwright-cli/response-2026-08-16T03-50-26-996Z.xndjson` (ignored local
browser evidence; request 18 in the `skill-creator-live3` session). It contains
no credentials. The final snapshot contains the generated
`permohonan-informasi-publik` package and its `$permohonan-informasi-publik`
default prompt marker.

Reproduce with `playwright-cli` by opening the route, authenticating with an
administrator test account, waiting for `Menunggu jawaban Anda`, submitting a
concrete package-creation instruction, then inspecting `requests`, the
corresponding `response-body`, and the final `snapshot`. Do not record account
credentials, raw model reasoning, or shell command strings in evidence.
