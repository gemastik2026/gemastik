# Fit Gov-Agent Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Gov-Agent overlay show its complete initial interface without body scrolling while keeping accumulated messages scrollable inside the conversation panel.

**Architecture:** Preserve the existing React structure and implement the fit contract in CSS. The dialog becomes strictly viewport-bounded, its main body stops scrolling, short desktop/tablet viewports receive height-aware density rules, and the optional conversation becomes the only flexible scroll region between fixed initial content and the composer.

**Tech Stack:** Next.js 16, React 19, TypeScript 6, CSS, Playwright 1.61, Vitest 4

## Global Constraints

- The initial header, welcome section, all six service topics, composer, and security footer must be visible together.
- The dialog and its main body must not require vertical scrolling.
- Only the message history may scroll internally after messages accumulate.
- Verify representative viewports at 1440 × 1000, 1366 × 768, and 390 × 844.
- Preserve existing copy, topics, icons, colors, readable font sizes, focus behavior, and touch targets.
- Preserve message submission, simulated replies, topic selection, focus trapping, Escape handling, focus restoration, backdrop closing, and body scroll locking.
- Do not change the floating assistant, hero chat entry, or Gov-Agent response logic.

---

## File Structure

- `tests/e2e/gov-agent.spec.ts` owns browser-level geometry, overflow, visibility, and interaction contracts for the overlay.
- `app/globals.css` owns dialog sizing, flex behavior, responsive density, and the conversation scroll boundary.
- No React component changes are planned because the existing markup already separates the dialog header, body, conversation, composer, and footer into usable layout units.

### Task 1: Keep the complete initial overlay inside every supported viewport

**Files:**
- Modify: `tests/e2e/gov-agent.spec.ts:1-90`
- Modify: `app/globals.css:500-665`
- Modify: `app/globals.css:781-873`
- Modify: `app/globals.css:1111-1357`

**Interfaces:**
- Consumes: Existing `.gov-agent-dialog`, `.gov-agent-dialog__body`, `.gov-agent-welcome`, `.topic-card`, `.gov-agent-composer`, and `.gov-agent-dialog__footer` DOM classes.
- Produces: `expectInitialOverlayFits(page: Page): Promise<void>`, a reusable Playwright geometry assertion used by desktop, short-laptop, and mobile tests.

- [ ] **Step 1: Add the failing initial-layout browser contract**

Change the Playwright import and add this helper immediately below it in `tests/e2e/gov-agent.spec.ts`:

```ts
import { expect, test, type Page } from "@playwright/test";

async function expectInitialOverlayFits(page: Page) {
  const body = page.locator(".gov-agent-dialog__body");
  const topicCards = page.locator(".topic-card");

  await expect(page.getByRole("heading", { name: "Halo!" })).toBeVisible();
  await expect(topicCards).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    await expect(topicCards.nth(index)).toBeVisible();
    await expect(topicCards.nth(index)).toBeInViewport();
  }
  await expect(page.locator(".gov-agent-composer")).toBeVisible();
  await expect(page.locator(".gov-agent-dialog__footer")).toBeVisible();

  const bodyOverflow = await body.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(bodyOverflow.scrollHeight).toBeLessThanOrEqual(
    bodyOverflow.clientHeight + 1,
  );
}
```

In the existing desktop test, call the helper after the dialog bounding-box assertions and before taking the dialog screenshot:

```ts
  expect(box?.height).toBeLessThanOrEqual(1000 * 0.91);
  await expectInitialOverlayFits(page);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-dialog.png" });
```

Add a dedicated short-laptop test between the desktop and mobile tests:

```ts
test("short laptop shows the complete initial overlay without scrolling", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();

  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(350);
  const box = await dialog.boundingBox();

  expect(box).not.toBeNull();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1366);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(768);
  await expectInitialOverlayFits(page);
});
```

In the mobile test, call the same helper after its dialog bounding-box assertions:

```ts
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);
  await expectInitialOverlayFits(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
```

- [ ] **Step 2: Run the initial-layout contract and confirm the current body overflows**

Run:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium --grep "short laptop"
```

Expected: FAIL at `scrollHeight <= clientHeight + 1` because the current short-laptop dialog body is vertically scrollable before any conversation starts.

- [ ] **Step 3: Bound the dialog and make its initial body non-scrolling**

In `app/globals.css`, replace the sizing and flex declarations for the dialog, header, and body with these values while retaining their existing borders, colors, radius, shadow, and animation:

```css
.gov-agent-dialog {
  width: min(88vw, 1420px);
  height: min(86dvh, 920px);
  max-height: calc(100dvh - 24px);
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(211, 223, 242, 0.9);
  border-radius: 28px;
  background: rgba(255, 255, 255, 0.985);
  box-shadow: var(--shadow-md);
  animation: dialog-in 240ms var(--ease) both;
}

.gov-agent-dialog__header {
  min-height: 76px;
  flex: 0 0 auto;
  padding: 0 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #e9eff8;
}

.gov-agent-dialog__body {
  min-height: 0;
  flex: 1;
  padding: 28px 32px 20px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
```

Add fixed flex participation to the existing welcome, topics, and footer rules:

```css
.gov-agent-welcome {
  min-height: 232px;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 30px;
  border-bottom: 1px solid #eef2f8;
}

.gov-agent-topics {
  flex: 0 0 auto;
  padding: 24px 0 20px;
}

.gov-agent-dialog__footer {
  min-height: 42px;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: #8496b2;
  border-top: 1px solid #edf1f7;
  font-size: 0.7rem;
}
```

Replace the composer positioning rule so it remains in normal flow, reserves space for its character count, and moves to the bottom when no conversation exists:

```css
.gov-agent-composer {
  position: static;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 0 18px;
  margin-top: auto;
  background: white;
}

.gov-agent-composer__count {
  position: absolute;
  left: 17px;
  bottom: -15px;
  color: #8194b3;
  font-size: 0.69rem;
}
```

Delete `margin-top: 0` from the existing `.gov-agent-composer` rule inside `@media (max-width: 680px)` so the initial mobile composer also remains anchored to the bottom.

- [ ] **Step 4: Add height-aware density for short desktop and tablet screens**

Insert this media query after the existing `@media (max-width: 420px)` block and before the reduced-motion block:

```css
@media (max-height: 820px) and (min-width: 681px) {
  .gov-agent-dialog {
    height: calc(100dvh - 24px);
  }

  .gov-agent-dialog__header {
    min-height: 64px;
    padding-inline: 24px;
  }

  .gov-agent-dialog__body {
    padding: 16px 24px 14px;
  }

  .gov-agent-welcome {
    min-height: 150px;
    gap: 24px;
  }

  .gov-agent-welcome h3 {
    margin-bottom: 7px;
    font-size: 2rem;
  }

  .gov-agent-welcome__mascot {
    width: 150px;
  }

  .gov-agent-topics {
    padding: 14px 0 12px;
  }

  .gov-agent-topics > h3 {
    margin-bottom: 8px;
  }

  .gov-agent-topics__grid {
    gap: 8px;
  }

  .topic-card {
    min-height: 72px;
    padding: 10px 12px;
  }

  .topic-card__icon {
    width: 40px;
    height: 40px;
  }

  .gov-agent-composer {
    padding-block: 2px 14px;
  }

  .gov-agent-composer__count {
    bottom: -12px;
  }

  .gov-agent-dialog__footer {
    min-height: 36px;
  }
}
```

- [ ] **Step 5: Run the focused initial-layout tests and confirm all three viewports pass**

Run:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium --grep "desktop Gov-Agent|short laptop"
npx playwright test tests/e2e/gov-agent.spec.ts --project=mobile-chromium --grep "mobile layout"
```

Expected: all three tests PASS; the initial dialog body reports no vertical overflow and every topic card is visible within the viewport.

- [ ] **Step 6: Commit the initial fit contract**

```bash
git add app/globals.css tests/e2e/gov-agent.spec.ts
git commit -m "fix: fit initial Gov-Agent overlay to viewport"
```

### Task 2: Confine accumulated messages to an internal scroll region

**Files:**
- Modify: `tests/e2e/gov-agent.spec.ts:44-60`
- Modify: `app/globals.css:743-754`
- Modify: `app/globals.css:1284-1286`

**Interfaces:**
- Consumes: Task 1's non-scrolling `.gov-agent-dialog__body` and bottom-anchored `.gov-agent-composer`.
- Produces: `.conversation` as the only flexible vertical region and `.conversation__messages` as the only element with `overflow-y: auto`.

- [ ] **Step 1: Add the failing conversation overflow assertions**

In the desktop journey, immediately after the existing assertion for the PBB reply, add:

```ts
  const dialogBody = page.locator(".gov-agent-dialog__body");
  const conversationMessages = page.locator(".conversation__messages");
  const bodyOverflow = await dialogBody.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  const messageOverflow = await conversationMessages.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));

  expect(bodyOverflow.scrollHeight).toBeLessThanOrEqual(
    bodyOverflow.clientHeight + 1,
  );
  expect(messageOverflow.scrollHeight).toBeGreaterThan(
    messageOverflow.clientHeight,
  );
  await expect(page.locator(".gov-agent-composer")).toBeVisible();
  await expect(page.locator(".gov-agent-dialog__footer")).toBeVisible();
```

- [ ] **Step 2: Run the desktop journey and confirm the conversation contract fails**

Run:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium --grep "desktop Gov-Agent"
```

Expected: FAIL because the existing conversation does not participate as a bounded flex region after Task 1 disables scrolling on the dialog body.

- [ ] **Step 3: Make the conversation the only scrollable region**

Replace the existing conversation rules in `app/globals.css` with:

```css
.conversation {
  min-height: 72px;
  flex: 1 1 155px;
  margin-bottom: 14px;
  overflow: hidden;
  border: 1px solid #e4ebf5;
  border-radius: 16px;
  background: #f8fbff;
}

.conversation__messages {
  height: 100%;
  max-height: none;
  padding: 15px;
  overflow-y: auto;
  scrollbar-color: #bfd0e7 transparent;
  scrollbar-width: thin;
}

.conversation + .gov-agent-composer {
  margin-top: 0;
}
```

Inside `@media (max-width: 680px)`, replace the `.conversation__messages` maximum-height rule with a smaller minimum for the flexible container:

```css
  .conversation {
    min-height: 64px;
  }
```

This preserves all non-conversation sections, lets the panel take only the available space, and confines message scrolling to its child list.

- [ ] **Step 4: Run focused component and browser tests**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx
npx playwright test tests/e2e/gov-agent.spec.ts
```

Expected: all Gov-Agent component tests and all desktop/mobile Playwright tests PASS. The body remains non-scrolling after messages appear, while `.conversation__messages` has `scrollHeight > clientHeight`.

- [ ] **Step 5: Run full static and regression verification**

Run:

```bash
npm run lint
npm test
npm run build
```

Expected: ESLint exits successfully, the full Vitest suite passes, and Next.js completes a production build without type or compilation errors.

- [ ] **Step 6: Capture and inspect the final responsive states**

Run the completed browser suite once more so the existing screenshot statements generate fresh desktop and mobile captures:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts
```

Inspect `/tmp/gemastik-gov-agent-dialog.png` and `/tmp/gemastik-gov-agent-mobile.png`. Confirm that the header, welcome content, six topics, composer, character counter, and footer are all visible; no content is clipped; and the short-screen density remains readable.

- [ ] **Step 7: Commit the conversation scroll boundary**

```bash
git add app/globals.css tests/e2e/gov-agent.spec.ts
git commit -m "fix: contain Gov-Agent conversation scrolling"
```
