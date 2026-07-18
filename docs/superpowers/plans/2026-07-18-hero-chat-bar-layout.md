# Hero Chat Bar Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the Gov-Agent chat bar directly below “PEMKAB BOJONEGORO” inside the hero and cap its desktop width at 640px.

**Architecture:** Keep the existing `Hero` component and Gov-Agent interaction contract intact. Move only the existing chat entry markup into the hero identity container, then adapt its CSS from a standalone page section to a centered inline hero control with responsive width.

**Tech Stack:** Next.js 16, React 19, TypeScript, CSS, Vitest, Testing Library, Playwright

## Global Constraints

- The chat bar must be inside the hero and appear after the main heading.
- The chat bar maximum width on large screens must be exactly 640px.
- On narrow screens, the chat bar must fit the hero safe area without horizontal overflow.
- Existing accessible labels, refs, dialog behavior, focus restoration, and floating-agent behavior must remain unchanged.
- Do not change the dialog, conversation content, icons, placeholder copy, popular services, or floating-agent behavior.

---

### Task 1: Place and Size the Hero Chat Bar

**Files:**
- Modify: `tests/home-page.test.tsx:43-58`
- Modify: `tests/e2e/gov-agent.spec.ts:11-19`
- Modify: `components/hero.tsx:12-51`
- Modify: `app/globals.css:182-244`
- Modify: `app/globals.css:1123-1129`

**Interfaces:**
- Consumes: `HeroProps.openAgent(trigger?: HTMLElement | null): void` and `HeroProps.heroChatRef: RefObject<HTMLButtonElement | null>`.
- Produces: the same accessible button named `Ceritakan kebutuhan Anda kepada Gov-Agent`, now nested inside `[data-testid="official-hero"]` after its `h1`, with `.agent-entry__button` capped at 640px.

- [ ] **Step 1: Write failing DOM-placement and browser-geometry tests**

Replace the existing placement assertion in `tests/home-page.test.tsx` with:

```tsx
it("places the Gov-Agent entry inside the hero after the title and shows six services", () => {
  render(<Home />);

  const hero = screen.getByTestId("official-hero");
  const title = screen.getByRole("heading", { name: "PEMKAB BOJONEGORO" });
  const chat = screen.getByRole("button", {
    name: /ceritakan kebutuhan anda/i,
  });

  expect(hero).toContainElement(chat);
  expect(
    title.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  expect(screen.getAllByTestId("popular-service")).toHaveLength(6);
  expect(
    screen.getByText(/prototipe tidak menyimpan data pribadi/i),
  ).toBeInTheDocument();
});
```

After the existing desktop heading assertion in `tests/e2e/gov-agent.spec.ts`, add:

```ts
const hero = page.getByTestId("official-hero");
const chatEntry = page.getByRole("button", {
  name: /ceritakan kebutuhan anda kepada gov-agent/i,
});
await expect(hero).toContainText("PEMKAB BOJONEGORO");
await expect(chatEntry).toBeVisible();
expect(await chatEntry.evaluate((element) => element.closest("[data-testid='official-hero']") !== null)).toBe(true);
const chatEntryBox = await chatEntry.boundingBox();
expect(chatEntryBox).not.toBeNull();
expect(chatEntryBox?.width).toBeLessThanOrEqual(640);
```

- [ ] **Step 2: Run the focused unit test to verify it fails**

Run: `npm test -- tests/home-page.test.tsx`

Expected: FAIL because the chat button is not contained by the hero.

- [ ] **Step 3: Move the existing entry markup into the hero identity block**

Change `components/hero.tsx` so the component returns one hero section and the existing chat markup follows the heading:

```tsx
export function Hero({ openAgent, heroChatRef }: HeroProps) {
  return (
    <section id="beranda" className="official-hero" data-testid="official-hero">
      <SiteHeader />
      <div className="official-hero__identity">
        <Image
          src="/images/pemkab-logo.png"
          alt=""
          width={403}
          height={599}
          priority
        />
        <p>SELAMAT DATANG DI SITUS RESMI</p>
        <h1>PEMKAB BOJONEGORO</h1>
        <div className="agent-entry" aria-label="Mulai percakapan Gov-Agent">
          <button
            ref={heroChatRef}
            className="agent-entry__button"
            type="button"
            aria-label="Ceritakan kebutuhan Anda kepada Gov-Agent"
            onClick={(event) => openAgent(event.currentTarget)}
          >
            <span className="agent-entry__leading">
              <MessageSquareText aria-hidden="true" size={20} />
            </span>
            <span className="agent-entry__placeholder">
              Ceritakan kebutuhan Anda…
            </span>
            <span className="agent-entry__attachment" aria-hidden="true">
              <Paperclip size={20} />
            </span>
            <span className="agent-entry__send" aria-hidden="true">
              <ArrowRight size={22} />
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Adapt the entry styles for inline hero placement**

Replace the standalone section styles in `app/globals.css` with:

```css
/* Chat entry inside the hero */
.agent-entry {
  position: relative;
  z-index: 5;
  width: min(100%, 640px);
  margin: 24px auto 0;
}

.agent-entry__button {
  width: 100%;
  min-height: 68px;
  margin-inline: auto;
  padding: 8px 9px 8px 17px;
  display: flex;
  align-items: center;
  gap: 13px;
  border: 1px solid var(--border-strong);
  border-radius: 22px;
  color: var(--muted);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 12px 34px rgba(31, 73, 125, 0.1);
  cursor: text;
  transition:
    border-color 180ms ease,
    box-shadow 180ms ease,
    transform 180ms ease;
}
```

In the `@media (max-width: 680px)` block, replace the `.agent-entry` padding rule with:

```css
.agent-entry {
  margin-top: 20px;
}
```

Keep the existing mobile button height, hidden secondary icons, and send-button size rules unchanged.

- [ ] **Step 5: Run focused tests and the desktop browser check**

Run:

```bash
npm test -- tests/home-page.test.tsx tests/gov-agent-ui.test.tsx
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium
```

Expected: all focused Vitest tests pass; the desktop Playwright test passes with the chat entry inside the hero and no wider than 640px.

- [ ] **Step 6: Run the full verification suite**

Run:

```bash
npm test
npm run lint
npm run build
npx playwright test
```

Expected: all Vitest and Playwright tests pass, ESLint reports no errors, and the Next.js production build succeeds.

- [ ] **Step 7: Commit the implementation**

```bash
git add components/hero.tsx app/globals.css tests/home-page.test.tsx tests/e2e/gov-agent.spec.ts
git commit -m "feat: move chat bar into hero"
```
