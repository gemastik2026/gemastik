# Institution Skills Description Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the institution Skill page description clear and friendly for new users.

**Architecture:** This is a copy-only change in the workspace agent Skill page. A focused Vitest contract test will keep the approved Indonesian description from being unintentionally replaced.

**Tech Stack:** Next.js, TypeScript, Vitest.

## Global Constraints

- Use exactly: `Kelola koleksi Skill untuk instansi Anda. Setiap Skill disimpan dalam folder terpisah dan menggunakan file SKILL.md sebagai panduan utama untuk menentukan fungsi serta cara penggunaannya.`
- Do not change page behavior, data flow, or layout.

---

### Task 1: Update the Skill page description

**Files:**
- Create: `tests/components/institution-skills-page.test.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx:33`

**Interfaces:**
- Consumes: The `PageHeader` description string in the workspace agent Skill page.
- Produces: An approved, user-facing description rendered by `PageHeader`.

- [ ] **Step 1: Write the failing test**

```ts
expect(source).toContain(
  'Kelola koleksi Skill untuk instansi Anda. Setiap Skill disimpan dalam folder terpisah dan menggunakan file SKILL.md sebagai panduan utama untuk menentukan fungsi serta cara penggunaannya.',
);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/components/institution-skills-page.test.ts`
Expected: FAIL because the old description remains in the page source.

- [ ] **Step 3: Write minimal implementation**

```tsx
description="Kelola koleksi Skill untuk instansi Anda. Setiap Skill disimpan dalam folder terpisah dan menggunakan file SKILL.md sebagai panduan utama untuk menentukan fungsi serta cara penggunaannya."
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/components/institution-skills-page.test.ts`
Expected: PASS.

- [ ] **Step 5: Run relevant static verification**

Run: `npm run typecheck`
Expected: PASS with no TypeScript diagnostics.

- [ ] **Step 6: Commit**

```bash
git add app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx tests/components/institution-skills-page.test.ts docs/superpowers/plans/2026-07-29-institution-skills-description.md
git commit -m "fix: clarify institution skills description"
```
