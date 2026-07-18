# Dismissible Gov-Agent Bubble Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an accessible close control that hides only the floating Gov-Agent text bubble for the current page lifecycle while leaving the mascot trigger usable.

**Architecture:** `GovAgent` owns a page-lifecycle boolean because it remains mounted while the dialog temporarily replaces the floating trigger. It passes the visibility value and dismiss callback into the presentational `FloatingAgent`, which conditionally renders the bubble and always renders the mascot button.

**Tech Stack:** React 19 state, TypeScript, Next.js 16, Lucide React, Vitest, React Testing Library, user-event, CSS.

## Global Constraints

- The close control hides only the text bubble; it never hides the mascot trigger.
- The dismissed state survives opening and closing the dialog while the current page remains mounted.
- A full page reload restores the bubble to its initial visible state.
- Do not use `localStorage`, `sessionStorage`, cookies, or backend persistence.
- Do not change when the floating agent appears or how the Gov-Agent dialog works.
- The close button's accessible name is exactly “Tutup pemberitahuan Gov-Agent”.

---

### Task 1: Add the dismissible floating bubble behavior

**Files:**
- Modify: `tests/gov-agent-ui.test.tsx`
- Modify: `components/gov-agent.tsx`
- Modify: `components/floating-agent.tsx`
- Modify: `app/globals.css`

**Interfaces:**
- Consumes: existing `GovAgent`, `FloatingAgent`, `openAgent(trigger?: HTMLElement | null): void`, and `closeAgent(): void` behavior.
- Produces: `FloatingAgentProps` with `showTooltip: boolean` and `onDismissTooltip: () => void`; `GovAgent` owns `isFloatingTooltipVisible: boolean`, initialized to `true`.

- [ ] **Step 1: Write the failing interaction test**

Extend the existing “shows the consistent mascot trigger only after the inline chat is passed” test in `tests/gov-agent-ui.test.tsx` after `floatingTrigger` is found and its image assertion passes:

```tsx
    const tooltip = screen.getByText("Butuh bantuan layanan?").closest(
      ".floating-agent__tooltip",
    );
    expect(tooltip).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Tutup pemberitahuan Gov-Agent",
      }),
    );

    expect(
      screen.queryByText("Butuh bantuan layanan?"),
    ).not.toBeInTheDocument();
    expect(floatingTrigger).toBeInTheDocument();

    await user.click(floatingTrigger);
    expect(screen.getByRole("dialog", { name: /gov-agent/i })).toBeVisible();
    await waitFor(() => expect(floatingTrigger).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /tutup gov-agent/i }));

    expect(
      await screen.findByRole("button", { name: /buka bantuan gov-agent/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Butuh bantuan layanan?"),
    ).not.toBeInTheDocument();
```

Remove the old final click/dialog assertions that this expanded sequence replaces.

- [ ] **Step 2: Run the focused test to verify RED**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx -t "shows the consistent mascot trigger"
```

Expected: FAIL because no button named `Tutup pemberitahuan Gov-Agent` exists.

- [ ] **Step 3: Add page-lifecycle tooltip state to `GovAgent`**

In `components/gov-agent.tsx`, add state beside the existing floating visibility state:

```tsx
  const [hasPassedChat, setHasPassedChat] = useState(false);
  const [isFloatingTooltipVisible, setIsFloatingTooltipVisible] = useState(true);
```

Replace the `FloatingAgent` render with:

```tsx
      {hasPassedChat && !isOpen ? (
        <FloatingAgent
          onOpen={openAgent}
          showTooltip={isFloatingTooltipVisible}
          onDismissTooltip={() => setIsFloatingTooltipVisible(false)}
        />
      ) : null}
```

This state intentionally has no persistence or reset effect: a reload remounts `GovAgent` with `true`, while dialog open/close cycles preserve the current value.

- [ ] **Step 4: Render an accessible close button conditionally in `FloatingAgent`**

Update `components/floating-agent.tsx`:

```tsx
import { X } from "lucide-react";
import Image from "next/image";

type FloatingAgentProps = {
  onOpen: (trigger: HTMLButtonElement) => void;
  showTooltip: boolean;
  onDismissTooltip: () => void;
};

export function FloatingAgent({
  onOpen,
  showTooltip,
  onDismissTooltip,
}: FloatingAgentProps) {
  return (
    <div className="floating-agent" data-testid="floating-agent">
      {showTooltip ? (
        <div className="floating-agent__tooltip">
          <div aria-hidden="true">
            <strong>Butuh bantuan layanan?</strong>
            <span>Chat dengan Gov-Agent</span>
          </div>
          <button
            className="floating-agent__tooltip-close"
            type="button"
            aria-label="Tutup pemberitahuan Gov-Agent"
            onClick={onDismissTooltip}
          >
            <X aria-hidden="true" size={15} strokeWidth={2} />
          </button>
        </div>
      ) : null}
      <button
        className="floating-agent__button"
        type="button"
        aria-label="Buka bantuan Gov-Agent"
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <Image
          src="/images/gov-agent-mascot.png"
          alt=""
          width={137}
          height={171}
          sizes="72px"
        />
      </button>
    </div>
  );
}
```

The copy remains hidden from assistive technology as before, while the interactive close control is exposed with its explicit accessible name.

- [ ] **Step 5: Style the close control**

Add after `.floating-agent__tooltip span` in `app/globals.css`:

```css
.floating-agent__tooltip-close {
  position: absolute;
  z-index: 1;
  top: 7px;
  right: 7px;
  width: 28px;
  height: 28px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 50%;
  color: #68809f;
  background: transparent;
  cursor: pointer;
  transition: color 160ms ease, background 160ms ease;
}

.floating-agent__tooltip-close:hover {
  color: var(--navy-900);
  background: #eef4fc;
}

.floating-agent__tooltip-close:focus-visible {
  outline: 3px solid rgba(11, 108, 255, 0.25);
  outline-offset: 1px;
}
```

Keep the existing tooltip right padding of `40px`, which reserves space for the close control.

- [ ] **Step 6: Run the focused test to verify GREEN**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx -t "shows the consistent mascot trigger"
```

Expected: the focused test passes.

- [ ] **Step 7: Run the complete automated checks**

Run:

```bash
npm test
npm run lint
npm run build
```

Expected: all Vitest tests pass, ESLint reports no errors, and the Next.js production build completes successfully.

- [ ] **Step 8: Review the diff and commit the implementation**

Run:

```bash
git diff --check
git diff -- tests/gov-agent-ui.test.tsx components/gov-agent.tsx components/floating-agent.tsx app/globals.css
git status --short
```

Confirm that unrelated existing changes in `README.md`, `next-env.d.ts`, and the captured website files are not staged. Then commit only the feature files:

```bash
git add tests/gov-agent-ui.test.tsx components/gov-agent.tsx components/floating-agent.tsx app/globals.css
git commit -m "feat: make Gov-Agent bubble dismissible"
```
