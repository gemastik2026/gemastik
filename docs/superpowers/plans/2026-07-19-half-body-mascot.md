# Half-Body Gov-Agent Mascot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Present the existing high-resolution Gov-Agent artwork as a half-body mascot in both the floating trigger and dialog welcome section.

**Architecture:** Keep `public/images/gov-agent-mascot.png` as the sole, unchanged source image. CSS will crop it per context: the existing circular button will scale and vertically translate its image, while a new dialog-only overflow-hidden viewport will contain the same top-aligned image through its waist.

**Tech Stack:** Next.js 16, React 19, TypeScript, CSS, Vitest, React Testing Library, Playwright.

## Global Constraints

- Both presentations must continue to use `public/images/gov-agent-mascot.png`; do not edit, duplicate, resize, regenerate, or otherwise modify that PNG.
- The floating trigger must preserve its existing 76 px desktop and 68 px mobile dimensions, border, shadow, tooltip behavior, open behavior, and animation timing.
- The floating crop must retain the headdress, face, headphones, waving hand, and upper torso while hiding the legs.
- The dialog crop must retain the headdress, face, headphones, waving hand, uniform, and institutional details through approximately the waist while hiding the legs.
- Keep the current dialog mascot footprint and alignment at desktop and tablet widths; retain the smaller treatment at widths up to 680 px.
- Retain the existing rule that hides the dialog mascot at widths up to 420 px.
- Do not change mascot colors, expression, pose, dialog behavior, tooltip behavior, copy, or animation timing.

---

## File Structure

- `components/gov-agent-dialog.tsx` — adds the semantic visual viewport around the existing dialog mascot image without changing its source, alt text, or intrinsic dimensions.
- `app/globals.css` — defines the dialog viewport crop, updates the floating image crop, and keeps the existing responsive breakpoints and animation duration.
- `tests/gov-agent-ui.test.tsx` — asserts the dialog mascot is rendered inside the crop viewport and preserves its existing image contract.
- `tests/e2e/gov-agent.spec.ts` — captures the existing desktop and mobile dialog states and adds DOM geometry assertions for the crop viewport before visual inspection.

### Task 1: Add a Dialog Crop Viewport and Half-Body Floating Crop

**Files:**
- Modify: `tests/gov-agent-ui.test.tsx:56-77`
- Modify: `components/gov-agent-dialog.tsx:119-140`
- Modify: `app/globals.css:598-644`
- Modify: `app/globals.css:977-1004`
- Modify: `app/globals.css:1247-1255`

**Interfaces:**
- Consumes: `GovAgentDialog`'s existing `next/image` source `/images/gov-agent-mascot.png`, alt text `Mascot Gov-Agent melambaikan tangan`, intrinsic `width={1254}`, and intrinsic `height={1254}`.
- Produces: `.gov-agent-welcome__mascot-viewport`, a dialog-only `div` that clips a top-aligned `.gov-agent-welcome__mascot`; `.floating-agent__button img` rest and raised transforms that share the same scale and crop alignment.

- [ ] **Step 1: Write the failing dialog crop contract test**

In the existing `opens from the inline chat and restores focus after Escape` test in `tests/gov-agent-ui.test.tsx`, replace the two direct mascot assertions with the following exact contract. It proves the same high-resolution source image remains available to assistive technology and is now owned by the visual crop viewport:

```tsx
    const dialogMascot = screen.getByAltText(/mascot gov-agent/i);
    expect(dialogMascot).toHaveAttribute("width", "1254");
    expect(dialogMascot).toHaveAttribute("height", "1254");
    expect(dialogMascot.parentElement).toHaveClass(
      "gov-agent-welcome__mascot-viewport",
    );
```

- [ ] **Step 2: Run the focused test to verify RED**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx -t "opens from the inline chat"
```

Expected: FAIL because the mascot image's parent does not yet have class `gov-agent-welcome__mascot-viewport`.

- [ ] **Step 3: Add the dialog-only crop viewport**

In `components/gov-agent-dialog.tsx`, replace the direct welcome mascot image with this wrapper and unchanged `Image` properties:

```tsx
            <div className="gov-agent-welcome__mascot-viewport">
              <Image
                className="gov-agent-welcome__mascot"
                src="/images/gov-agent-mascot.png"
                alt="Mascot Gov-Agent melambaikan tangan"
                width={1254}
                height={1254}
                priority
              />
            </div>
```

Do not add an alternate asset, `fill` layout, a second image, or a different alt string. The `div` exists only to make the visual clipping boundary explicit.

- [ ] **Step 4: Implement desktop/tablet and mobile dialog crop rules**

Replace the current `.gov-agent-welcome__mascot` rule in `app/globals.css` with these two rules. The 152 px viewport ends just above the trouser section at the current 208 px artwork scale, retaining the uniform emblems and waving hand; the image remains top aligned so its headdress cannot be clipped.

```css
.gov-agent-welcome__mascot-viewport {
  width: 208px;
  height: 152px;
  flex: 0 0 auto;
  align-self: flex-end;
  margin-right: 7%;
  overflow: hidden;
}

.gov-agent-welcome__mascot {
  width: 100%;
  height: auto;
  display: block;
  filter: drop-shadow(0 14px 20px rgba(24, 87, 146, 0.14));
}
```

In `@media (max-width: 900px)`, move the existing tablet margin adjustment from the image to the viewport:

```css
  .gov-agent-welcome__mascot-viewport {
    margin-right: 3%;
  }
```

In `@media (max-width: 680px)`, replace the existing dialog mascot rule with this smaller viewport rule. It preserves the existing 110 px visual footprint and crops after the uniform rather than showing the legs:

```css
  .gov-agent-welcome__mascot-viewport {
    width: 110px;
    height: 82px;
    margin-right: 0;
  }
```

In `@media (max-width: 420px)`, replace the existing image-hide selector with:

```css
  .gov-agent-welcome__mascot-viewport {
    display: none;
  }
```

- [ ] **Step 5: Apply the floating button crop and keep its animation geometry aligned**

Replace the existing `.floating-agent__button img` rule and `@keyframes mascot-float` in `app/globals.css` with the following. The existing button remains the circular overflow-hidden viewport; the 2× scale and 16 px resting translation bring the headdress, face, headphones, waving hand, and upper torso into view. Both animation endpoints use that same crop, with only the existing 4 px vertical lift changing.

```css
.floating-agent__button img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center top;
  transform: translateY(16px) scale(2);
  animation: mascot-float 3s ease-in-out infinite;
}

@keyframes mascot-float {
  0%, 100% { transform: translateY(16px) scale(2); }
  50% { transform: translateY(12px) scale(2); }
}
```

Do not change `.floating-agent__button` dimensions, padding, border, shadow, border radius, or the `3s ease-in-out infinite` animation declaration.

- [ ] **Step 6: Run the focused test to verify GREEN**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx -t "opens from the inline chat"
```

Expected: PASS. The dialog still opens, locks page scrolling, autofocuses the composer, restores focus after Escape, and its mascot image is nested inside `.gov-agent-welcome__mascot-viewport`.

- [ ] **Step 7: Run the relevant UI regression suite**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx
```

Expected: PASS. Existing floating-trigger visibility, tooltip-dismissal, dialog interaction, and conversation tests remain unchanged and green.

- [ ] **Step 8: Commit the crop implementation**

Run:

```bash
git diff --check
git diff -- tests/gov-agent-ui.test.tsx components/gov-agent-dialog.tsx app/globals.css
git status --short
```

Confirm that the pre-existing `README.md` modification and untracked `Situs Resmi Pemkab Bojonegoro*` capture files are not staged. Then commit only the mascot feature files:

```bash
git add tests/gov-agent-ui.test.tsx components/gov-agent-dialog.tsx app/globals.css
git commit -m "style: crop Gov-Agent mascot to half body"
```

### Task 2: Verify Crop Geometry and Responsive Visual Presentation

**Files:**
- Modify: `tests/e2e/gov-agent.spec.ts:24-55`
- Modify: `tests/e2e/gov-agent.spec.ts:85-111`
- Verify: `public/images/gov-agent-mascot.png`
- Verify: `components/gov-agent-dialog.tsx`
- Verify: `components/floating-agent.tsx`
- Verify: `app/globals.css`

**Interfaces:**
- Consumes: the viewport class and CSS dimensions produced by Task 1, plus existing Playwright `desktop-chromium` (1440 × 1000) and `mobile-chromium` (390 × 844) projects.
- Produces: browser-level proof that the dialog crop viewport has the intended desktop/mobile size and screenshot evidence that both contexts preserve required facial, headphone, hand, and uniform details while excluding the legs.

- [ ] **Step 1: Add desktop crop-viewport geometry assertions**

In the desktop test, immediately after `await expect(dialog).toBeVisible();`, add this assertion before the existing 350 ms wait and dialog-size checks:

```ts
  const desktopMascotViewport = dialog.locator(
    ".gov-agent-welcome__mascot-viewport",
  );
  await expect(desktopMascotViewport).toBeVisible();
  await expect(desktopMascotViewport).toHaveCSS("overflow", "hidden");
  await expect(desktopMascotViewport).toHaveCSS("width", "208px");
  await expect(desktopMascotViewport).toHaveCSS("height", "152px");
```

- [ ] **Step 2: Add mobile crop-viewport geometry assertions**

In the mobile test, immediately after `await expect(dialog).toBeVisible();`, add this assertion before the existing wait and bounding-box checks:

```ts
  const mobileMascotViewport = dialog.locator(
    ".gov-agent-welcome__mascot-viewport",
  );
  await expect(mobileMascotViewport).toBeVisible();
  await expect(mobileMascotViewport).toHaveCSS("overflow", "hidden");
  await expect(mobileMascotViewport).toHaveCSS("width", "110px");
  await expect(mobileMascotViewport).toHaveCSS("height", "82px");
```

- [ ] **Step 3: Run the browser tests to verify the new geometry assertions**

Run:

```bash
npx playwright test
```

Expected: Both `desktop-chromium` and `mobile-chromium` tests pass. The desktop screenshot `/tmp/gemastik-gov-agent-dialog.png`, mobile screenshot `/tmp/gemastik-gov-agent-mobile.png`, and floating screenshot `/tmp/gemastik-gov-agent-floating.png` are refreshed.

- [ ] **Step 4: Inspect desktop and mobile screenshots**

Open `/tmp/gemastik-gov-agent-dialog.png`, `/tmp/gemastik-gov-agent-floating.png`, and `/tmp/gemastik-gov-agent-mobile.png`. Confirm all of the following:

- Desktop dialog: the mascot starts at the headdress, keeps face, both headphones, waving hand, full uniform front, and institutional emblems visible, and ends near the waist without legs.
- Desktop floating trigger: the headdress, face, headphones, waving hand, and upper torso fill the 76 px circle; neither the headdress nor face is clipped; no legs are visible.
- Mobile dialog (390 px width): the smaller mascot keeps the same half-body composition and remains inside the dialog viewport without horizontal overflow.
- Mobile floating trigger: after scrolling past the inline chat, the 68 px circular trigger keeps the same compact upper-body crop.

If any required feature is cut off or legs remain visible, adjust only Task 1's crop dimensions or transforms, rerun the focused Vitest test and `npx playwright test`, then repeat this inspection. Do not modify the PNG or alter interaction code.

- [ ] **Step 5: Run complete automated verification**

Run:

```bash
npm test
npm run lint
npm run build
```

Expected: all Vitest suites pass, ESLint reports no errors, and the Next.js production build completes successfully.

- [ ] **Step 6: Commit browser regression coverage**

Run:

```bash
git diff --check
git diff -- tests/e2e/gov-agent.spec.ts
git status --short
```

Confirm the same pre-existing `README.md` modification and untracked website captures remain unstaged. Then commit the Playwright coverage only:

```bash
git add tests/e2e/gov-agent.spec.ts
git commit -m "test: verify Gov-Agent mascot crops"
```

## Self-Review

### Spec coverage

- Floating head-through-upper-torso crop: Task 1, Steps 5–7; Task 2, Step 4.
- Dialog head-through-waist crop with waving hand and institutional uniform details: Task 1, Steps 3–6; Task 2, Steps 1 and 4.
- Same unchanged 1254 × 1254 source PNG in both contexts: Task 1, Steps 1 and 3; global constraints.
- Existing floating dimensions, chrome, and animation timing: global constraints and Task 1, Step 5.
- Existing desktop/tablet alignment, <=680 px smaller dialog presentation, and <=420 px hidden dialog mascot: Task 1, Step 4; Task 2, Step 2.
- UI crop contract, interaction regression protection, complete unit/lint/build verification, and responsive screenshots: Task 1, Steps 1, 6–7; Task 2, Steps 1–5.

No spec requirements are unassigned.

### Placeholder scan

The plan contains no unresolved markers, undefined interfaces, or unspecified test actions. Every implementation change includes exact markup, CSS, test code, commands, and expected results.

### Type and selector consistency

All tasks use the same `.gov-agent-welcome__mascot-viewport` selector, preserve `.gov-agent-welcome__mascot` for the image, and use the existing image source and 1254 × 1254 intrinsic dimensions. The Playwright selectors and React Testing Library parent-class assertion match the component markup specified in Task 1.
