# Platform Skills Page Loading Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the authenticated `/platform/skills` page render its Skill collection instead of falling into the management error boundary.

**Architecture:** Keep the existing Client Component contract unchanged. Add a named server-side adapter in the platform Skill actions module for the two-argument duplicate callback, then pass that server action reference directly from the Server Component page so Next.js can serialize it across the RSC boundary.

**Tech Stack:** Next.js App Router, React Server/Client Components, TypeScript, Vitest, Playwright.

## Global Constraints

- Preserve the existing duplicate behavior: platform duplicate requests use an empty duplicate name.
- Do not change the shared `SkillCollection` lifecycle API or workspace page behavior.
- Verify the real authenticated route at `http://localhost:3000/platform/skills`.

---

### Task 1: Add a regression test for the Server Action boundary

**Files:**
- Create: `systems/platform/web/tests/components/platform-skills-page.test.tsx`

**Interfaces:**
- Consumes the platform page's rendered props and mocked platform Skill actions.
- Produces a regression assertion that `SkillCollection.onDuplicate` is the named server action adapter, not an inline function.

- [x] **Step 1: Write the failing test**

Mock auth, scope, Skill collection data, page chrome, and platform actions. Invoke the async page function and assert the captured `onDuplicate` prop equals `duplicateSkillCollectionAction`.

- [x] **Step 2: Run the focused test to verify it fails**

Run: `npm run test --workspace @gemastik/platform-web -- tests/components/platform-skills-page.test.tsx`

Expected: FAIL because the page currently passes an inline arrow function instead of the named adapter.

---

### Task 2: Expose and use a serializable duplicate Server Action

**Files:**
- Modify: `systems/platform/web/app/(management)/platform/skills/actions.ts`
- Modify: `systems/platform/web/app/(management)/platform/skills/page.tsx`

**Interfaces:**
- `duplicateSkillCollectionAction(skillId: string, lockVersion: number)` calls the existing `duplicateSkillAction(skillId, "", lockVersion)`.
- The page passes `duplicateSkillCollectionAction` directly as `SkillCollection.onDuplicate`.

- [x] **Step 1: Add the named Server Action adapter**

Place the exported async adapter next to `duplicateSkillAction`; preserve the existing duplicate implementation and empty-name behavior.

- [x] **Step 2: Replace the inline page callback**

Import the adapter and pass it directly to `SkillCollection`.

- [x] **Step 3: Run the focused regression test**

Run: `npm run test --workspace @gemastik/platform-web -- tests/components/platform-skills-page.test.tsx`

Expected: PASS.

---

### Task 3: Verify the full user flow

**Files:**
- No additional committed files.

- [x] **Step 1: Run focused and related tests**

Run: `npm run test --workspace @gemastik/platform-web -- tests/components/platform-skills-page.test.tsx tests/components/skill-collection.test.tsx`

Expected: PASS with zero failures.

- [x] **Step 2: Run typecheck and lint**

Run: `npm run typecheck --workspace @gemastik/platform-web` and `npm run lint --workspace @gemastik/platform-web`

Expected: Both commands exit successfully.

- [x] **Step 3: Reproduce the authenticated browser journey**

Log in as `services.i9f18@slmail.me`, navigate to `/platform/skills`, and verify the page has meaningful Skill collection content, no management error state, no framework overlay, and no relevant console errors.

- [x] **Step 4: Verify the production build**

Run: `npm run build --workspace @gemastik/platform-web`

Expected: Build exits successfully.
