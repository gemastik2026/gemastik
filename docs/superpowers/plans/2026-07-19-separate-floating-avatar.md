# Separate Floating Avatar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the floating Gov-Agent avatar visually stable by giving it a dedicated bust image.

**Architecture:** `FloatingAgent` renders a separate historical bust asset at its natural aspect ratio. `GovAgentDialog` retains the current full-body source, so the two visual contexts cannot affect one another through CSS cropping.

**Tech Stack:** Next.js `Image`, React, CSS, Vitest, Playwright.

## Global Constraints

- Preserve the dialog's `/images/gov-agent-mascot.png` artwork and crop.
- Do not use transform-based crop or a mascot animation on the floating avatar.
- Keep the existing floating button sizing, border, tooltip, and accessibility label.

---

### Task 1: Lock the separate avatar contract

**Files:**
- Modify: `tests/gov-agent-ui.test.tsx`
- Modify: `tests/project-contract.test.ts`

- [x] **Step 1: Write the failing test**

Assert the floating image source contains `gov-agent-avatar`, uses `137` by `171` intrinsic dimensions, and the stylesheet has no floating-mascot transform animation contract.

- [x] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/gov-agent-ui.test.tsx tests/project-contract.test.ts`

Expected: FAIL because the floating trigger still references the full-body source and dimensions.

- [x] **Step 3: Implement the minimal asset and component change**

Copy the existing historical bust image to `public/images/gov-agent-avatar.png`, point `FloatingAgent` to it with width `137` and height `171`, and use an ordinary contained image rule with no mascot transform/animation.

- [x] **Step 4: Run targeted tests**

Run: `npm test -- tests/gov-agent-ui.test.tsx tests/project-contract.test.ts`

Expected: PASS.

- [x] **Step 5: Run end-to-end validation**

Run: `npm test && npm run lint && npm run build && npx playwright test`

Expected: all commands exit `0`; the browser journey confirms the trigger survives opening and closing the dialog.

- [x] **Step 6: Commit**

Run: `git add components/floating-agent.tsx app/globals.css public/images/gov-agent-avatar.png tests/gov-agent-ui.test.tsx tests/project-contract.test.ts docs/superpowers && git commit -m "fix: separate floating Gov-Agent avatar"`
