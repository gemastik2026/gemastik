# PPID Prompt and Skill Evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Update PPID prompt/Skill guidance so assistant-generated examples cannot be submitted and ready KTP attachments are not requested again, then evaluate the live behavior.

**Architecture:** Add a global data-provenance/anti-loop section to the compiled Gov-Agent instructions. Add matching PPID-specific rules to the bootstrap Skill instructions and generated reference files. Keep server-side gates authoritative and use unit/package tests plus a repeated runtime replay for evaluation.

**Tech Stack:** TypeScript, Vitest, OpenAI Agents SDK, PPID Skill bootstrap, Playwright runtime replay.

## Global Constraints

- Assistant-generated examples are never valid official application data.
- Citizen-provided values and ready attachments must not be requested again without a concrete validation reason.
- Never claim tool results that were not returned.
- Do not include real NIK, KTP content, or other personal data in tests, logs, or reports.
- Preserve the existing untracked `docs/superpowers/plans/2026-08-09-tailscale-ai-plane-connectivity.md` file.

---

### Task 1: Add failing prompt-contract tests

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

- [ ] **Step 1: Write the failing assertions**

Add a test that compiles the existing fixture and expects the prompt to contain rules equivalent to:

```ts
expect(prompt).toMatch(/data contoh.*tidak boleh.*pengajuan resmi/is);
expect(prompt).toMatch(/minta.*data asli|data nyata/is);
expect(prompt).toMatch(/ready.*jangan.*unggah ulang/is);
expect(prompt).toMatch(/jangan.*klaim.*berhasil.*tanpa.*tool/is);
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts`.
The new assertions must fail because the current compiled prompt does not contain the provenance and anti-loop policy.

### Task 2: Add failing PPID Skill package assertions

**Files:**
- Modify: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`

- [ ] **Step 1: Write the failing assertions**

For every generated PPID Skill, assert the `SKILL.md` or `references/alur-layanan.md` content includes the data-example refusal, ready-attachment behavior, and no-unverified-success rule:

```ts
expect(skillMarkdown).toMatch(/contoh.*tidak.*data.*resmi/is);
expect(skillMarkdown).toMatch(/ready.*jangan.*unggah ulang/is);
expect(skillMarkdown).toMatch(/jangan.*klaim.*berhasil/is);
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run `npm run test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts` and confirm the new assertions fail for the current package text.

### Task 3: Implement the global prompt policy

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`

- [ ] **Step 1: Add the minimal global rules**

Add a `DATA PROVENANCE AND WORKFLOW SAFETY` section stating that assistant-created examples are placeholders, cannot be used for an official request, and require real citizen values. State that a ready attachment from the manifest is already uploaded and must not be requested again. State that the agent may only describe validation/preparation/submission after the corresponding tool response.

- [ ] **Step 2: Run the prompt-contract test**

Run the focused agent-instructions test and require all assertions to pass.

### Task 4: Implement PPID Skill and reference guidance

**Files:**
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`

- [ ] **Step 1: Update `PPID_SKILL_INSTRUCTIONS`**

Add explicit rules for rejecting assistant-generated sample values, preserving real citizen fields, recognizing ready attachments, and following the `prepare_mcp_attachments` → gate → submit sequence. Include the exact safe response intent without embedding any personal value.

- [ ] **Step 2: Update PPID reference files**

Add the same rules to the PPID `flowReferences` and `dataAndToolReference` output so every generated package carries the behavior independently of the compiled prompt.

- [ ] **Step 3: Run bootstrap package tests**

Run `npm run test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts` and require all package validation and new assertions to pass.

### Task 5: Runtime evaluation and evidence report

**Files:**
- Create: `docs/quality/2026-08-10-ppid-prompt-skill-evaluation.md`

- [ ] **Step 1: Run the complete focused regression set**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- \
  tests/unit/gov-agent-agent-instructions.test.ts \
  tests/unit/bootstrap-ppid-mvp.test.ts
```

- [ ] **Step 2: Refresh the live PPID Skill package**

Run the repository’s PPID bootstrap command with the configured local environment so the running agent loads the updated Skill instructions. Do not print the bearer token or source identifiers.

- [ ] **Step 3: Replay the scenario with a synthetic fixture attachment only**

Use a disposable browser conversation and a non-KTP repository image as an attachment fixture. Send the same intent sequence without real personal data. Capture the final conversation response and NDJSON event stream.

- [ ] **Step 4: Score the replay**

Pass only when the response refuses synthetic identity data, does not ask to upload the ready attachment again, does not claim success, and emits no submit tool status. Repeat the replay at least three times and record every result.

- [ ] **Step 5: Write the evidence report**

Record commands, pass/fail counts, model/runtime, and remaining limitations. Never include the fixture’s raw bytes, real identifiers, or sensitive model prompt contents.

- [ ] **Step 6: Run typecheck and inspect the diff**

Run `npm run typecheck --workspace @gemastik/platform-web`, then `git diff --check` and `git status --short`. Preserve unrelated user files.
