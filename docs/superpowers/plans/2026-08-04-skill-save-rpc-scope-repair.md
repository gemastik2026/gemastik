# Scoped Skill Save Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make manual Skill saves persist through the current scope-aware `commit_skill_revision` RPC for both platform and institution editors.

**Architecture:** Keep the existing revision service pipeline for validation, immutable Storage uploads, manifest staging, cleanup, and audit. Replace only its final repository call with the canonical `commitSkillRevision(ctx, input)` adapter, which derives `p_owner_scope` and `p_institution_id` from `ResourceScope`. Add a unit regression that rejects the legacy adapter path, a repository contract check for platform and institution scopes, and browser verification that a saved edit survives reload.

**Tech Stack:** Next.js Server Actions, TypeScript, Supabase RPC/Storage, Vitest, Playwright.

## Global Constraints

- Do not change the database schema or add a new RPC.
- Use the existing `ResourceScope` and `SkillRepository.commitSkillRevision` contract.
- Preserve validation, immutable object upload, optimistic locking, conflict mapping, cleanup, and failure audit behavior.
- Never store or commit test credentials.
- Do not expose raw Supabase/database errors to the browser.

---

### Task 1: Add the failing canonical-adapter regression test

**Files:**
- Modify: `systems/platform/web/tests/unit/skill-revision-service.test.ts:10-41,57-140`

**Interfaces:**
- Consumes: `createSkillRevisionService`, `SkillRepository`, `platformScope`, and the existing valid `SKILL.md` fixture.
- Produces: a regression assertion that `service.commit()` passes `{ actorId, scope, agentId }` to `commitSkillRevision` and does not call `commitRevision`.

- [ ] **Step 1: Make the canonical mock return a successful receipt**

In the `repository()` test factory, give `commitSkillRevision` the same receipt currently returned by `commitRevision`, while leaving `commitRevision` mocked separately so the test can detect accidental use of the old method:

```ts
commitRevision: vi.fn().mockResolvedValue({
  skillId: "00000000-0000-4000-8000-000000000201",
  packageId: "00000000-0000-4000-8000-000000000202",
  revisionId: "00000000-0000-4000-8000-000000000203",
  lockVersion: 2,
}),
commitSkillRevision: vi.fn().mockResolvedValue({
  skillId: "00000000-0000-4000-8000-000000000201",
  packageId: "00000000-0000-4000-8000-000000000202",
  revisionId: "00000000-0000-4000-8000-000000000203",
  lockVersion: 2,
}),
```

- [ ] **Step 2: Add the failing service contract test**

Add this test in the `Skill revision service` suite:

```ts
it("commits through the canonical scoped repository adapter", async () => {
  const repo = repository();
  const service = createSkillRevisionService(repo);

  const result = await service.commit({
    actorId: "00000000-0000-4000-8000-000000000001",
    scope,
    agentId: "00000000-0000-4000-8000-000000000003",
    skillId: null,
    packageId: null,
    expectedLockVersion: 1,
    source: "manual",
    modelName: null,
    files: [{ path: "SKILL.md", bytes: Buffer.from(markdown) }],
  });

  expect(result.status).toBe("success");
  expect(repo.commitSkillRevision).toHaveBeenCalledWith(
    {
      actorId: "00000000-0000-4000-8000-000000000001",
      scope,
      agentId: "00000000-0000-4000-8000-000000000003",
    },
    expect.objectContaining({ source: "manual", expectedLockVersion: 1 }),
  );
  expect(repo.commitRevision).not.toHaveBeenCalled();
});
```

- [ ] **Step 3: Run the new test and verify it fails for the current root cause**

Run:

```bash
npx vitest run tests/unit/skill-revision-service.test.ts -t "canonical scoped repository adapter"
```

Expected result before the implementation change: FAIL because `commitRevision` is called and `commitSkillRevision` is not called.

- [ ] **Step 4: Commit the failing regression test**

```bash
git add systems/platform/web/tests/unit/skill-revision-service.test.ts
git commit -m "test: cover scoped skill revision saves"
```

### Task 2: Route editor revision commits through the scoped adapter

**Files:**
- Modify: `systems/platform/web/lib/skills/service.ts:150-165`

**Interfaces:**
- Consumes: `CommitInput` (`actorId`, `scope`, `agentId`, upload metadata, projection, and validation) and `SkillRepository.commitSkillRevision`.
- Produces: the existing `SkillCommitResult` returned by `createSkillRevisionService.commit()`.

- [ ] **Step 1: Replace only the final repository call**

Change the commit call from the legacy single-record adapter to the scoped adapter while preserving every prepared field:

```ts
const result = await repository.commitSkillRevision(
  {
    actorId: input.actorId,
    scope,
    agentId,
  },
  {
    skillId,
    packageId: input.packageId ?? skillId,
    revisionId,
    uploadId,
    expectedLockVersion: input.expectedLockVersion,
    source: input.source,
    rootChecksum: validated.package.rootChecksum,
    specFlavor: validated.package.specFlavor,
    validation: validated.package.validation,
    modelName: input.modelName,
    projection,
  },
);
```

Do not alter the upload loop, `replaceUploadFiles`, conflict detection, object cleanup, or audit metadata in this task.

- [ ] **Step 2: Run the focused service tests**

```bash
npx vitest run tests/unit/skill-revision-service.test.ts
```

Expected result: PASS, including the new canonical-adapter regression and existing upload/cleanup/validation tests.

- [ ] **Step 3: Commit the service fix**

```bash
git add systems/platform/web/lib/skills/service.ts
git commit -m "fix: use scoped adapter for skill saves"
```

### Task 3: Lock the repository scope contract for both resource types

**Files:**
- Modify: `systems/platform/web/tests/unit/skill-repository-audit.test.ts:72-120`

**Interfaces:**
- Consumes: `createSupabaseSkillRepository`, `platformScope`, `institutionScope`, and the existing RPC mock.
- Produces: contract coverage that the canonical adapter sends platform `null` institution ID and institution-specific ID without sending the obsolete `p_package_id` argument.

- [ ] **Step 1: Add a platform-scope RPC assertion**

Add a test using the same `replaceUploadFiles()` setup and RPC response shape as the institution test:

```ts
it("sends null institution_id for platform-scoped commits", async () => {
  const rpc = vi.fn().mockResolvedValue({
    data: {
      skill_id: "00000000-0000-4000-8000-000000000703",
      active_package_revision_id: "00000000-0000-4000-8000-000000000704",
      publication_status: "unpublished",
      lock_version: 1,
    },
    error: null,
  });
  const repository = createSupabaseSkillRepository({ rpc } as never);
  await repository.replaceUploadFiles("upload-id", [{
    id: "file-id",
    path: "SKILL.md",
    storageKey: "platform/skill/revision/checksum",
    mimeType: "text/markdown",
    byteSize: 1,
    checksum: "a".repeat(64),
    isText: true,
  }]);

  await repository.commitSkillRevision({
    actorId: "00000000-0000-4000-8000-000000000702",
    scope: platformScope(),
    agentId: GLOBAL_AGENT_ID,
  }, {
    skillId: "00000000-0000-4000-8000-000000000703",
    packageId: "00000000-0000-4000-8000-000000000705",
    revisionId: "00000000-0000-4000-8000-000000000704",
    uploadId: "upload-id",
    expectedLockVersion: 0,
    source: "migration",
    rootChecksum: "a".repeat(64),
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    modelName: null,
    projection: { name: "platform-test", description: "Test", instructions: "Test" },
  });

  expect(rpc).toHaveBeenCalledWith("commit_skill_revision", expect.objectContaining({
    p_owner_scope: "platform",
    p_institution_id: null,
  }));
  expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_package_id");
});
```

- [ ] **Step 2: Run repository contract tests**

```bash
npx vitest run tests/unit/skill-repository-audit.test.ts
```

Expected result: PASS for both institution and platform scope cases.

- [ ] **Step 3: Commit the contract coverage**

```bash
git add systems/platform/web/tests/unit/skill-repository-audit.test.ts
git commit -m "test: cover platform skill save scope"
```

### Task 4: Run the complete regression and static checks

**Files:**
- No source changes expected.

- [ ] **Step 1: Run all Skill-related unit/component tests**

```bash
npx vitest run \
  tests/unit/skill-revision-service.test.ts \
  tests/unit/skill-repository-audit.test.ts \
  tests/components/skill-studio.test.tsx \
  tests/components/skill-creator-workspace.test.tsx
```

- [ ] **Step 2: Run typecheck and lint for platform web**

```bash
npm run typecheck
npm run lint
```

- [ ] **Step 3: Verify the diff and repository state**

```bash
git diff --check HEAD~3..HEAD
git status --short --branch
```

Expected result: all focused tests, typecheck, and lint pass; only the intended spec, plan, service, and test changes are present.

### Task 5: Verify the browser save and reload journey

**Files:**
- No credentials or browser state committed.

- [ ] **Step 1: Run the existing fixture-backed manual save E2E when the confirmed test target is enabled**

```bash
npx playwright test tests/e2e/agent-skill-studio.spec.ts -g "creates manual skill, persists via commit_skill_revision"
```

The test must reach `Tersimpan` and confirm the new skill exists in Supabase. If the repository's explicit E2E guard is disabled, record that fact and use the authenticated local smoke below instead of weakening the guard.

- [ ] **Step 2: Run an authenticated local platform smoke with the user-provided account**

Using the already authenticated browser session, open `/platform/skills`, create or select a disposable Skill, edit its `SKILL.md`, click **Simpan skill**, reload the page, and assert the edited markdown is still present and the status is `Tersimpan`. Do not place the email/password in a file or command committed to git.

- [ ] **Step 3: Clean up only disposable smoke data**

Delete the disposable Skill through the existing lifecycle UI/action, verify it no longer appears in `/platform/skills`, and close the browser session. Do not delete or alter the pre-existing system workflow.

- [ ] **Step 4: Record verification evidence**

Record the passing test commands, the saved-and-reloaded result, and any intentionally skipped guarded E2E condition in the final response. Do not record credentials, tokens, raw file contents, or database error payloads.
