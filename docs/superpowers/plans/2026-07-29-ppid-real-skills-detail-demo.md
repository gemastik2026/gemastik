# PPID Real Skills and Detail Chat Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provision three real PPID MCP-backed skills and show safe landing-modal-style chat previews in their Skill Studio detail pages.

**Architecture:** The PPID bootstrap owns canonical package content and validates the real adapter discovery before publishing. A small client preview component is selected by canonical skill name and injected into the reusable Skill Studio as a non-mutating tab.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Vitest, Supabase-backed Skill lifecycle, PPID Streamable HTTP MCP.

## Global Constraints

- Never execute MCP from a detail-page preview.
- Only the discovered, healthy `PPID Adapter` provides PPID tool identities at runtime.
- Every write workflow retains the existing consent/review/confirmation gate.

---

### Task 1: Define canonical PPID package templates

**Files:**
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Test: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`

- [ ] Add a failing assertion for three named skills and their expected MCP operation strings.
- [ ] Run `npx vitest run tests/unit/bootstrap-ppid-mvp.test.ts`; expect the old two-skill bootstrap assertion to fail.
- [ ] Replace stale per-workspace drafts with three package specifications containing fields, `SKILL.md`, flow reference, and MCP reference content.
- [ ] Ensure provisioning uses `GLOBAL_AGENT_ID`, updates packages through the Skill lifecycle, publishes all three, and verifies the discovered real tool names.
- [ ] Re-run the focused unit test; expect it to pass.

### Task 2: Add a safe PPID chat preview component

**Files:**
- Create: `systems/platform/web/components/skill-studio/ppid-skill-conversation-preview.tsx`
- Test: `systems/platform/web/tests/components/ppid-skill-conversation-preview.test.tsx`

- [ ] Write failing component tests for each canonical skill preview, the non-mutating label, and its expected PPID operation.
- [ ] Run the focused test; expect failure because the component does not exist.
- [ ] Implement compact message bubbles/tool receipts based on the landing-page modal with one independent transcript per skill.
- [ ] Re-run the focused test; expect pass.

### Task 3: Surface the preview from the real detail page

**Files:**
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx`
- Test: `systems/platform/web/tests/components/skill-studio.test.tsx` (or focused new test)

- [ ] Write a failing test that passes a PPID preview key to `SkillStudio` and expects a Demo percakapan tab.
- [ ] Run it and confirm it fails.
- [ ] Pass the preview key only for the canonical PPID skill projection; add the tab to the generic studio; remove the local PPID-demo route override so the real collection/detail flow is used.
- [ ] Re-run the focused test; expect pass.

### Task 4: Verify

**Files:** all changed files.

- [x] Run focused bootstrap and component tests.
- [ ] Run `npm run typecheck` and `npm run lint` in `systems/platform/web`.
- [x] Run `npm run bootstrap:ppid-mvp -- ppid <source-path>` against the configured PPID Adapter and inspect its live-agent postcondition.

### Task 5: Close live provisioning and package-routing defects found in final review

**Files:**
- Modify: `systems/platform/web/components/skill-studio/ppid-skill-conversation-preview.tsx`
- Modify: `systems/platform/web/lib/skills/repository.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Test: `systems/platform/web/tests/components/ppid-skill-conversation-preview.test.tsx`
- Test: `systems/platform/web/tests/unit/skill-repository-audit.test.ts`

- [x] Add regression coverage for the normalized SKILL.md package slugs that the bootstrap persists.
- [x] Add a repository test asserting failure audits store ownership under `metadata.owner_scope`, matching the actual `audit_events` schema.
- [x] Replace fields only while an existing published package is unavailable, then restore publication after the complete replacement succeeds.
- [x] Run the focused tests and rerun the real PPID bootstrap with its configured model override; inspect the persisted live postcondition.
