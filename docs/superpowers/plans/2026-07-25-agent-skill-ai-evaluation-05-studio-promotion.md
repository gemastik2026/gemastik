# Agent Skill Evaluation Studio and Promotion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the complete Admin evaluation workspace to Skill Studio and promote one explicitly selected, checksum-revalidated candidate through the existing immutable revision lifecycle.

**Architecture:** Studio uses an Editor/Evaluasi tab split; a client hook holds all session artifacts in memory, consumes the same-origin SSE proxy with cursors, and issues explicit commands. Promotion is a server action that synchronously obtains a signed one-time bundle, revalidates every byte through the existing package service, commits a new revision under optimistic locking, audits only IDs/decision, then deletes the evaluator session.

**Tech Stack:** React 19, Next.js 16 App Router, TypeScript 6, shadcn/base UI components, Vitest/Testing Library, Playwright, existing Skill revision service.

## Global Constraints

- Only Admin Instansi can access or act.
- Eval set and trigger set require explicit approval; results have no autosave.
- Mutation confirmation names the tool and temporary argument summary, and requires explicit approve/reject.
- Blind comparison hides identities until preference is recorded.
- No special non-resumable/restart warning is added.
- No automatic candidate promotion or Agent publication occurs.
- Promotion revalidates path/checksum/frontmatter/size/package policy and preserves the old revision.

---

### Task 1: Add the in-memory event reducer and reconnect hook

**Files:**
- Create: `systems/platform/web/components/skill-studio/evaluation/types.ts`
- Create: `systems/platform/web/components/skill-studio/evaluation/reducer.ts`
- Create: `systems/platform/web/components/skill-studio/evaluation/use-skill-evaluation.ts`
- Create: `systems/platform/web/tests/components/skill-evaluation-reducer.test.ts`

**Interfaces:**
- Consumes: strict `EvaluationEvent` and same-origin management routes.
- Produces: `EvaluationUiState`, `reduceEvaluationEvent`, and `useSkillEvaluation`.

- [ ] **Step 1: Write failing reducer and reconnect tests**

```typescript
it("reduces every event and never stores an unknown payload", () => {
  const final = LOCKED_EVENTS.reduce(reduceEvaluationEvent, initialEvaluationUiState());
  expect(final.sessionState).toBe("ready_for_promotion");
  expect(final.candidates).toHaveLength(2);
  expect(JSON.stringify(final)).not.toMatch(/callbackToken|credential|reasoning/i);
});

it("reconnects from the last committed event id without duplicating events", async () => {
  const stream = fakeEvaluationStream([[1, 2], new Error("disconnect"), [3, 4]]);
  const hook = renderEvaluationHook(stream);
  await waitFor(() => expect(hook.current.lastEventId).toBe(4));
  expect(stream.requestedCursors).toEqual([0, 2]);
  expect(hook.current.receivedIds).toEqual([1, 2, 3, 4]);
});
```

- [ ] **Step 2: Implement exhaustive reducer state**

```typescript
export type EvaluationUiState = {
  sessionId: string | null;
  sessionState: EvaluationState | null;
  lastEventId: number;
  evalSet: EvalCase[];
  evalSetApproved: boolean;
  triggerSet: TriggerCase[];
  triggerSetApproved: boolean;
  runs: Record<string, RunProgress>;
  pendingConfirmation: ConfirmationRequiredEvent | null;
  benchmark: BenchmarkReadyEvent | null;
  candidates: CandidateReadyEvent[];
  optimization: OptimizationProgressEvent[];
  selectedCandidateId: string | null;
  error: EvaluationErrorEvent | null;
};
```

Use an exhaustive `switch` with a `never` assertion. Ignore duplicate/older event IDs, reject gaps by reconnecting from the last ID, and keep no generic event bag.

- [ ] **Step 3: Implement explicit commands and stream lifecycle**

The hook exposes `createSession`, `uploadInput`, `command`, `decideConfirmation`, `cancel`, and `selectCandidate`. It aborts fetch on unmount, retries retryable stream disconnects with bounded `250/500/1000/2000 ms` backoff, stops on terminal state, and clears state after successful promotion/cancel cleanup. Do not use localStorage, sessionStorage, IndexedDB, service worker cache, or autosave.

- [ ] **Step 4: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/skill-evaluation-reducer.test.ts
git add systems/platform/web/components/skill-studio/evaluation \
  systems/platform/web/tests/components/skill-evaluation-reducer.test.ts
git commit -m "feat: manage ephemeral evaluation ui state"
```

Expected: PASS with complete event exhaustiveness and cursor replay.

---

### Task 2: Build eval-set, progress, confirmation, and review surfaces

**Files:**
- Create: `systems/platform/web/components/skill-studio/evaluation/evaluation-workspace.tsx`
- Create: `systems/platform/web/components/skill-studio/evaluation/eval-set-editor.tsx`
- Create: `systems/platform/web/components/skill-studio/evaluation/benchmark-progress.tsx`
- Create: `systems/platform/web/components/skill-studio/evaluation/confirmation-dialog.tsx`
- Create: `systems/platform/web/components/skill-studio/evaluation/benchmark-review.tsx`
- Create: `systems/platform/web/tests/components/skill-evaluation-workspace.test.tsx`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx`

**Interfaces:**
- Consumes: Task 1 hook and existing `SkillEditorState`.
- Produces: Editor/Evaluasi tabs through scenario approval and benchmark review.

- [ ] **Step 1: Write failing user-flow tests**

```typescript
it("requires eval-set approval before benchmark", async () => {
  const user = userEvent.setup();
  render(<EvaluationWorkspace {...fixtureProps()} />);
  await user.click(screen.getByRole("button", { name: "Buat skenario dengan AI" }));
  expect(screen.getByRole("button", { name: "Jalankan benchmark" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Setujui eval set" }));
  expect(screen.getByRole("button", { name: "Jalankan benchmark" })).toBeEnabled();
});

it("pauses one run for mutation confirmation and preserves other progress", async () => {
  render(<EvaluationWorkspace {...fixtureProps({ event: CONFIRMATION_EVENT })} />);
  expect(screen.getByRole("dialog", { name: "Konfirmasi tool mutasi" })).toHaveTextContent("ppid.submit_request");
  expect(screen.getByText("Run 2 selesai")).toBeVisible();
  expect(screen.getByRole("button", { name: "Setujui sekali" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Tolak" })).toBeVisible();
});
```

- [ ] **Step 2: Add accessible Editor/Evaluasi tabs**

Wrap current editor content in `TabsContent value="editor"` and mount evaluation only for an existing Skill with `packageRevisionId`. Evaluation start is disabled while editor state is dirty, invalid, conflicted, or unsaved; explain the exact reason. Keep existing save/dirty guard behavior unchanged.

- [ ] **Step 3: Implement scenario editing and progress**

`EvalSetEditor` supports add/edit/delete/reorder, input upload, AI generation, edge/near-miss labels, expected output, and assertion rows with stable accessible labels. Approval sends the entire validated set once. Benchmark control uses a labeled repetitions select `1..5` default `3`.

`BenchmarkProgress` announces stage/case/repetition/configuration status via `aria-live="polite"` without rendering hidden labels in blind mode. `ConfirmationDialog` shows tool name and bounded temporary summary, expires visibly at 15 minutes, and has explicit approve-once/reject; closing the dialog does not approve.

- [ ] **Step 4: Implement side-by-side blind review**

Render output A/B, assertion pass/fail/evidence, summary statistics, variance flags, analyzer observations, and per-case Admin feedback. In blind mode, do not render baseline/candidate labels in DOM, accessibility names, test IDs, or source order metadata until preference submission. After submission, reveal identities and deltas.

- [ ] **Step 5: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/skill-studio.test.tsx \
  tests/components/skill-evaluation-workspace.test.tsx
git add systems/platform/web/components/skill-studio/skill-studio.tsx \
  systems/platform/web/components/skill-studio/evaluation \
  systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/agent/'[agentId]'/skills/'[skillId]'/page.tsx \
  systems/platform/web/tests/components/skill-evaluation-workspace.test.tsx
git commit -m "feat: review skill evaluation benchmarks"
```

Expected: PASS including keyboard focus, live progress, blind DOM identity, and confirmation behavior.

---

### Task 3: Add candidate and trigger optimization review

**Files:**
- Create: `systems/platform/web/components/skill-studio/evaluation/candidate-review.tsx`
- Create: `systems/platform/web/components/skill-studio/evaluation/description-optimizer.tsx`
- Modify: `systems/platform/web/components/skill-studio/evaluation/evaluation-workspace.tsx`
- Modify: `systems/platform/web/tests/components/skill-evaluation-workspace.test.tsx`

**Interfaces:**
- Consumes: candidate/optimization events and command hook.
- Produces: explicit improvement, candidate selection, trigger-set approval, description merge selection.

- [ ] **Step 1: Write failing cap/diff/selection tests**

```typescript
it("shows at most three candidates per round and two rounds", () => {
  render(<CandidateReview rounds={CANDIDATE_ROUNDS} {...handlers()} />);
  expect(screen.getAllByRole("radio", { name: /Pilih kandidat/ })).toHaveLength(6);
  expect(screen.queryByText("Putaran 3")).not.toBeInTheDocument();
});

it("does not merge optimized description until Admin selects it", async () => {
  const user = userEvent.setup();
  const onMerge = vi.fn();
  render(<DescriptionOptimizer result={OPTIMIZATION_RESULT} onMerge={onMerge} />);
  expect(screen.getByText("Skor test sebelum")).toBeVisible();
  expect(screen.getByText("Skor test sesudah")).toBeVisible();
  expect(onMerge).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Gunakan description ini" }));
  expect(onMerge).toHaveBeenCalledOnce();
});
```

- [ ] **Step 2: Render ranking as a multi-metric comparison**

Show assertion quality/human preference first, then variance, errors, duration, and tokens. Display patch operations and rationale; never label a candidate “lebih baik” from one metric. Invalid candidates remain visible with safe validation code and cannot be selected.

- [ ] **Step 3: Implement trigger optimization flow**

Show exactly 20 editable/ordered trigger cases with expected trigger labels; require approval. Show before/after description, train/test score and consistency for all iterations, and a description-only diff. The selected description remains evaluator-only until “Gunakan description ini”; selection updates the candidate ID/checksum returned by the event, not the local editor or active revision.

- [ ] **Step 4: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/skill-evaluation-workspace.test.tsx
git add systems/platform/web/components/skill-studio/evaluation \
  systems/platform/web/tests/components/skill-evaluation-workspace.test.tsx
git commit -m "feat: compare skill candidates and trigger optimization"
```

Expected: PASS; no local/active Skill mutation occurs before promotion.

---

### Task 4: Revalidate and promote a candidate as an immutable revision

**Files:**
- Create: `systems/platform/web/lib/skill-evaluations/promotion.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-promotion.test.ts`
- Modify: `systems/platform/web/lib/skills/service.ts`
- Modify: `systems/platform/web/lib/skills/repository.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- Modify: `systems/platform/web/components/skill-studio/evaluation/evaluation-workspace.tsx`

**Interfaces:**
- Consumes: `prepare_promotion` signed response, current lock version, existing validator and immutable revision service.
- Produces: `promoteEvaluationCandidate(input) -> SkillCommitSuccess`.

- [ ] **Step 1: Write failing promotion integrity/lifecycle tests**

```typescript
it("revalidates candidate bytes and preserves the old revision", async () => {
  const result = await promoteEvaluationCandidate(PROMOTION_INPUT, deps());
  expect(result.revisionId).not.toBe(SOURCE_REVISION_ID);
  expect(fakeRepo.revisions).toEqual(expect.arrayContaining([SOURCE_REVISION_ID, result.revisionId]));
  expect(fakePublication.calls).toHaveLength(0);
  expect(fakeEvaluator.deletedSessions).toEqual([SESSION_ID]);
});

it.each(["path", "checksum", "frontmatter", "size", "rootChecksum"] as const)(
  "rejects a bundle with invalid %s and creates no revision",
  async (fault) => {
    const broken = promotionDeps({ fault });
    await expect(promoteEvaluationCandidate(PROMOTION_INPUT, broken)).rejects.toThrow("PROMOTION_BUNDLE_INVALID");
    expect(broken.repo.commitCalls).toHaveLength(0);
  },
);
```

- [ ] **Step 2: Implement one-time bundle retrieval and full revalidation**

`prepare_promotion` must run only in `ready_for_promotion` and return the strict `PromotionBundle` over the signed evaluator channel. Decode the base64 `.skill` archive with the existing `20 MiB` archive bound, verify `archiveChecksum`, parse with `parseSkillUploadWithBytes`, compare every parsed path/size/checksum against the closed file manifest, verify `rootChecksum`, reject duplicate/non-normalized/symlink paths, then call `validatePackageFilesWithBytes`.

Add a `commitEvaluationCandidate` adapter to `createSkillRevisionService` that reuses `commit()` with source `"ai"` and model `"gemma4:31b"`; do not create an alternate SQL revision path. Preserve optimistic locking so concurrent Studio save returns the existing conflict result.

- [ ] **Step 3: Audit only promotion IDs and clean the session**

After successful commit, append:

```typescript
{
  action: "skill_evaluation.promoted",
  objectType: "skill_package_revision",
  objectId: result.revisionId,
  metadata: {
    sessionId, agentId, sourceRevisionId, resultRevisionId: result.revisionId,
  },
}
```

Then delete the evaluator session. If cleanup fails, promotion remains committed, UI reports successful revision plus cleanup correlation ID, and an operational cleanup metric increments without payload. Never call Agent publish/activate.

- [ ] **Step 4: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-revision-service.test.ts \
  tests/unit/skill-evaluation-promotion.test.ts \
  tests/components/skill-evaluation-workspace.test.tsx
git add systems/platform/web/lib/skill-evaluations/promotion.ts \
  systems/platform/web/lib/skills/service.ts systems/platform/web/lib/skills/repository.ts \
  systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/agent/'[agentId]'/skills/actions.ts \
  systems/platform/web/components/skill-studio/evaluation/evaluation-workspace.tsx \
  systems/platform/web/tests/unit/skill-evaluation-promotion.test.ts
git commit -m "feat: promote evaluated skill candidates"
```

Expected: PASS; new immutable revision exists, old revision remains, active published Agent is unchanged, and session is cleaned.
