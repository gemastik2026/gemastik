# Floating Avatar Framing Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the Gov-Agent floating avatar's complete headdress, face, headphones, chin, and upper shoulders visible inside both circular button sizes.

**Architecture:** Preserve the existing high-resolution mascot and circular overflow viewport. Correct only the image transform by anchoring scaling to the top center, reducing zoom to `1.6`, and limiting the vertical animation to `-5px` through `-7px`.

**Tech Stack:** Next.js 16, CSS, Vitest, Playwright.

## Global Constraints

- Do not modify or duplicate `public/images/gov-agent-mascot.png`.
- Preserve the 76 px desktop and 68 px mobile button sizes, border, shadow, tooltip, click behavior, and `3s ease-in-out infinite` animation timing.
- Keep the complete headdress, face, headphones, chin, and upper shoulders visible throughout the animation.
- Do not change the dialog mascot crop or any chat behavior.

---

### Task 1: Correct and Lock the Floating Crop

**Files:**
- Modify: `tests/project-contract.test.ts`
- Modify: `app/globals.css:985-1012`

**Interfaces:**
- Consumes: `.floating-agent__button` as the existing circular clipping viewport and `/images/gov-agent-mascot.png` as the unchanged image source.
- Produces: a top-anchored `scale(1.6)` crop using `translateY(-5px)` at rest and `translateY(-7px)` at the animation peak.

- [ ] **Step 1: Write the failing stylesheet contract**

Add this test inside `describe("Next.js project contract", ...)`:

```ts
  it("keeps the floating mascot fully framed throughout its animation", () => {
    const stylesheet = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );

    expect(stylesheet).toContain("transform-origin: top center;");
    expect(stylesheet).toContain(
      "transform: translateY(-5px) scale(1.6);",
    );
    expect(stylesheet).toContain(
      "50% { transform: translateY(-7px) scale(1.6); }",
    );
  });
```

- [ ] **Step 2: Run the contract test and verify RED**

Run:

```bash
npm test -- tests/project-contract.test.ts -t "keeps the floating mascot"
```

Expected: FAIL because the current stylesheet has no `transform-origin: top center` and still uses `scale(2)` with positive translations.

- [ ] **Step 3: Implement the approved crop**

Update the existing floating image rule and animation keyframes in `app/globals.css`:

```css
.floating-agent__button img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center top;
  transform-origin: top center;
  transform: translateY(-5px) scale(1.6);
  animation: mascot-float 3s ease-in-out infinite;
}

@keyframes mascot-float {
  0%, 100% { transform: translateY(-5px) scale(1.6); }
  50% { transform: translateY(-7px) scale(1.6); }
}
```

- [ ] **Step 4: Run focused and complete unit verification**

Run:

```bash
npm test -- tests/project-contract.test.ts -t "keeps the floating mascot"
npm test
```

Expected: the focused test passes and all 15 Vitest tests pass.

- [ ] **Step 5: Verify actual desktop and mobile framing**

Run the app from this worktree on port 3100 and capture the floating button at 1440 × 1000 and 390 × 844. Confirm the complete headdress, face, headphones, chin, and upper shoulders remain visible at both animation endpoints; confirm no legs appear.

- [ ] **Step 6: Run final checks and commit**

Run:

```bash
npm run lint
npm run build
git diff --check
```

Expected: ESLint reports no errors, the production build completes, and Git reports no whitespace errors. Commit only `tests/project-contract.test.ts` and `app/globals.css`:

```bash
git add tests/project-contract.test.ts app/globals.css
git commit -m "fix: keep floating mascot fully framed"
```

## Self-Review

- The test fails against the current `scale(2)` crop and covers all three approved transform declarations.
- The implementation changes only the floating image transform and matching animation keyframes.
- Desktop/mobile button sizes, source asset, overlay mascot, interaction behavior, and animation timing remain unchanged.
- The plan contains no placeholders or undefined selectors.
