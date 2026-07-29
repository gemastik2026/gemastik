# Workspace Agent Skill Scope Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load the PPID workspace Skills detail page without passing an empty workspace slug into scope validation.

**Architecture:** The workspace route already owns the validated `institutionSlug` route parameter. Pass that value to `getAgentSkillCollection`, whose service boundary will use it to construct the `ResourceScope` needed by `getSkillCollection`. A focused service test will model the agent and Skills queries and demonstrate that a valid workspace slug completes the collection load.

**Tech Stack:** Next.js 16 server components, TypeScript, Zod, Supabase client mocks, Vitest.

## Global Constraints

- Preserve `institutionScope`'s non-empty slug validation; do not make invalid scopes valid.
- Do not change URLs, data records, permissions, or singleton-agent behavior.
- Use the established `GLOBAL_AGENT_ID` when querying scoped Skills.
- The fix must be covered by a regression test that would fail with `institutionSlug: ""`.

---

### Task 1: Propagate the workspace slug into the Skill collection loader

**Files:**
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx:17`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts:67-73`
- Modify: `systems/platform/web/lib/agents/service.ts:119-145`
- Test: `systems/platform/web/tests/unit/agent-skill-collection.test.ts`

**Interfaces:**
- Consumes: `institutionSlug` from `AgentEditorPage` route params and the existing `membership.institutionId`.
- Produces: `getAgentSkillCollection(institutionId: string, institutionSlug: string, agentId: string)` which creates `institutionScope({ institutionId, institutionSlug })`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/agent-skill-collection.test.ts`. Mock `createAdminSupabase` so `from("agents")` resolves the global agent and `from("skills")` resolves a scoped Skill. Exercise the service with a non-empty slug:

```ts
it("loads institution skills with the workspace slug", async () => {
  await expect(getAgentSkillCollection(
    "00000000-0000-4000-8000-000000000002",
    "ppid",
    GLOBAL_AGENT_ID,
  )).resolves.toMatchObject({
    skills: [{ id: "00000000-0000-4000-8000-000000000003" }],
  });
});
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `npm test -- tests/unit/agent-skill-collection.test.ts`

Expected: FAIL because the service has no three-argument signature and still calls `institutionScope` with an empty slug, producing Zod `too_small`.

- [ ] **Step 3: Implement the minimal route and service change**

Change the service signature and scope construction:

```ts
export async function getAgentSkillCollection(
  institutionId: string,
  institutionSlug: string,
  agentId: string,
) {
  const targetInstitutionId = z.uuid().parse(institutionId);
  const scope = institutionScope({ institutionId: targetInstitutionId, institutionSlug });
  // existing agentPromise and getSkillCollection(scope) continue unchanged
}
```

At the only route call site, pass the route parameter:

```ts
data = await getAgentSkillCollection(
  membership.institutionId,
  institutionSlug,
  agentId,
);
```

Apply the same three arguments in `loadSkillCollectionAction` so refreshing
the collection preserves the valid workspace scope:

```ts
const data = await getAgentSkillCollection(
  membership.institutionId,
  institutionSlug,
  agentId,
);
```

- [ ] **Step 4: Run the focused test to verify it passes**

Run: `npm test -- tests/unit/agent-skill-collection.test.ts`

Expected: PASS; the mocked collection loads and no Zod minimum-length error is thrown.

- [ ] **Step 5: Run static and adjacent regression checks**

Run:

```bash
npm run typecheck
npm test -- tests/unit/agent-skill-collection.test.ts tests/unit/skill-scope-service.test.ts
```

Expected: both typecheck and focused test suite pass.

- [ ] **Step 6: Commit the implementation**

```bash
git add \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts' \
  systems/platform/web/lib/agents/service.ts \
  systems/platform/web/tests/unit/agent-skill-collection.test.ts
git commit -m "fix: load workspace skill scope with route slug"
```
