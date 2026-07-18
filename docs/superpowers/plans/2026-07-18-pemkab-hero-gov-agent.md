# Pemkab Bojonegoro Hero with Gov-Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a polished, responsive Next.js homepage prototype for Pemkab Bojonegoro with an 80%-viewport Gov-Agent chat dialog and a mascot that appears only after the inline hero chat has been passed.

**Architecture:** Next.js App Router renders the static institutional page as server components, while a small client-side Gov-Agent shell owns dialog state, simulated messages, focus management, and chat-bar visibility. Deterministic service-topic logic lives in a framework-independent module so its behavior can be developed test-first; React Testing Library covers the dialog contract, and Playwright/browser screenshots cover responsive visual behavior.

**Tech Stack:** Next.js App Router, React, TypeScript, CSS, Lucide React, Vitest, Testing Library, Playwright.

## Global Constraints

- Follow `docs/superpowers/specs/2026-07-18-pemkab-hero-gov-agent-design.md`.
- The Gov-Agent experience is a client-side interactive prototype with no backend, AI API, authentication, database, upload, cookie, or local-storage integration.
- Reuse the supplied Pemkab logo, Bojonegoro landmark reference, and Gov-Agent mascot reference.
- The desktop chat overlay must occupy approximately 88% of the viewport width and 86% of its height; mobile uses the viewport minus a small safe margin.
- The desktop navbar is transparent over the hero and preserves the original site's complete menu structure; the inline chat bar sits in normal document flow immediately after the hero.
- The floating trigger uses the same Gov-Agent mascot character as the dialog, including its orange batik headband, headphones, face, and uniform.
- The floating mascot appears only after the user has scrolled past the inline hero chat, and remains hidden while the inline chat is visible or the dialog is open.
- Preserve the user's existing `README.md` modification and the untracked legacy-site assets.
- Respect `prefers-reduced-motion`, keyboard navigation, focus restoration, Escape-to-close, and page scroll locking.

---

### Task 1: Establish the Next.js project and visual reference

**Files:**
- Create: `package.json`
- Create: `package-lock.json`
- Create: `tsconfig.json`
- Create: `next-env.d.ts`
- Create: `next.config.ts`
- Create: `eslint.config.mjs`
- Create: `vitest.config.ts`
- Create: `vitest.setup.ts`
- Create: `app/layout.tsx`
- Create: `public/images/pemkab-logo.png`
- Create: `public/images/bojonegoro-landmarks.png`
- Create: `public/images/gov-agent-mascot.png`
- Create: `docs/design/pemkab-gov-agent-concept.png`

**Interfaces:**
- Consumes: supplied reference screenshots and legacy assets.
- Produces: a runnable/testable Next.js base, global font metadata, and stable public asset paths used by later tasks.

- [ ] **Step 1: Generate, inspect, and obtain approval for the complete visual concept**

Use the `imagegen` skill to generate a desktop full-page concept containing the navigation, complete hero, landmark stage, inline chat, popular-services continuation, and the open 80%-viewport Gov-Agent dialog state. Inspect it with `view_image`, present it to the user, and do not write application code until the user accepts the visual concept. Save the accepted concept as `docs/design/pemkab-gov-agent-concept.png`.

- [ ] **Step 2: Create the test runner configuration**

Create `package.json` with scripts `dev`, `build`, `lint`, `test`, and `test:watch`. Install Next.js/React with `npm install next@latest react@latest react-dom@latest lucide-react` and dev tooling with `npm install -D typescript @types/node @types/react @types/react-dom eslint eslint-config-next vitest jsdom @vitejs/plugin-react @testing-library/react @testing-library/jest-dom @testing-library/user-event playwright`. Configure TypeScript, Next.js, ESLint, and Vitest for `jsdom`, global test APIs, the `@/` alias, and `vitest.setup.ts`.

- [ ] **Step 3: Add a failing project-contract test**

Create `tests/project-contract.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("Next.js project contract", () => {
  it("provides the three public identity assets", () => {
    const root = process.cwd();
    for (const file of [
      "public/images/pemkab-logo.png",
      "public/images/bojonegoro-landmarks.png",
      "public/images/gov-agent-mascot.png",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
  });
});
```

- [ ] **Step 4: Run the test and verify RED**

Run: `npm test -- tests/project-contract.test.ts`

Expected: FAIL because the three copied public assets do not exist yet.

- [ ] **Step 5: Scaffold the minimal application shell**

Create `app/layout.tsx`:

```tsx
import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });

export const metadata: Metadata = {
  title: "Pemkab Bojonegoro — Layanan Publik",
  description: "Portal layanan publik Kabupaten Bojonegoro dengan Gov-Agent.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id"><body className={jakarta.variable}>{children}</body></html>;
}
```

- [ ] **Step 6: Materialize the supplied assets**

Copy the Pemkab logo from `Situs Resmi Pemkab Bojonegoro_files/logo-kabupaten.png`, the supplied mascot screenshot from `/mnt/c/Users/faishal/Pictures/Screenshots/Screenshot 2026-07-18 214344.png`, and a transparent landmark illustration derived from the supplied official-site screenshot into the three exact `public/images` paths. Crop only surrounding whitespace/background where necessary; do not redraw institutional marks.

- [ ] **Step 7: Verify GREEN**

Run: `npm test -- tests/project-contract.test.ts`

Expected: PASS with all three public assets found.

- [ ] **Step 8: Commit the project base**

```bash
git add package.json package-lock.json tsconfig.json next-env.d.ts next.config.ts eslint.config.mjs vitest.config.ts vitest.setup.ts app/layout.tsx tests/project-contract.test.ts public/images docs/design/pemkab-gov-agent-concept.png
git commit -m "chore: scaffold Pemkab Gov-Agent prototype"
```

### Task 2: Implement deterministic simulated conversation behavior

**Files:**
- Create: `lib/gov-agent.ts`
- Create: `tests/gov-agent.test.ts`

**Interfaces:**
- Consumes: a service-topic id or arbitrary user string.
- Produces: `ServiceTopic`, `ChatMessage`, `SERVICE_TOPICS`, `createUserMessage(text)`, and `getSimulatedReply(text, topicId?)` for the client dialog.

- [ ] **Step 1: Write failing behavior tests**

Create `tests/gov-agent.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createUserMessage, getSimulatedReply, SERVICE_TOPICS } from "@/lib/gov-agent";

describe("Gov-Agent simulation", () => {
  it("defines the six approved service topics", () => {
    expect(SERVICE_TOPICS.map((topic) => topic.title)).toEqual([
      "Persyaratan KTP", "Perizinan Usaha", "Cek Bansos",
      "Layanan Kesehatan", "Pajak Daerah", "Laporan & Pengaduan",
    ]);
  });

  it("normalizes a user message", () => {
    expect(createUserMessage("  Saya butuh KTP  ")).toMatchObject({
      role: "user", text: "Saya butuh KTP",
    });
  });

  it("returns a contextual KTP response", () => {
    expect(getSimulatedReply("Bagaimana mengurus KTP?").text).toMatch(/KTP|Dukcapil/i);
  });

  it("returns a safe fallback for an unknown request", () => {
    expect(getSimulatedReply("Saya punya kebutuhan lain").text).toMatch(/bantu|layanan/i);
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npm test -- tests/gov-agent.test.ts`

Expected: FAIL with `Cannot find module '@/lib/gov-agent'`.

- [ ] **Step 3: Implement the minimal simulation module**

Create immutable service-topic data with ids `ktp`, `usaha`, `bansos`, `kesehatan`, `pajak`, and `pengaduan`. Implement `createUserMessage` using a module-level id counter and trimmed text. Implement `getSimulatedReply` with topic-id priority, then keyword matching (`ktp|dukcapil`, `usaha|nib|izin`, `bansos|bantuan`, `kesehatan|puskesmas|bpjs`, `pajak|pbb`, `lapor|aduan`), followed by a concise general-service fallback. Every reply must state that this is assistance, not a final administrative decision.

- [ ] **Step 4: Verify GREEN and refactor**

Run: `npm test -- tests/gov-agent.test.ts`

Expected: 4 tests PASS with no warnings.

- [ ] **Step 5: Commit the conversation module**

```bash
git add lib/gov-agent.ts tests/gov-agent.test.ts
git commit -m "feat: add Gov-Agent conversation simulation"
```

### Task 3: Build the accessible Gov-Agent interaction shell

**Files:**
- Create: `components/gov-agent.tsx`
- Create: `components/gov-agent-dialog.tsx`
- Create: `components/floating-agent.tsx`
- Create: `components/icons.tsx`
- Create: `tests/gov-agent-ui.test.tsx`

**Interfaces:**
- Consumes: `heroChatRef: RefObject<HTMLButtonElement | null>` owned by the Gov-Agent shell and the exports from `lib/gov-agent.ts`.
- Produces: `GovAgent` wrapper with a render prop `{ openAgent, heroChatRef }`, an accessible modal dialog, and a floating mascot trigger.

- [ ] **Step 1: Write failing dialog interaction tests**

Create `tests/gov-agent-ui.test.tsx` with a local `IntersectionObserver` stub and tests that:

```tsx
render(<GovAgent>{({ openAgent, heroChatRef }) => (
  <button ref={heroChatRef} onClick={openAgent}>Ceritakan kebutuhan Anda</button>
)}</GovAgent>);

await user.click(screen.getByRole("button", { name: /ceritakan kebutuhan/i }));
expect(screen.getByRole("dialog", { name: /gov-agent/i })).toBeInTheDocument();
expect(document.body).toHaveStyle({ overflow: "hidden" });

await user.keyboard("{Escape}");
expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
expect(screen.getByRole("button", { name: /ceritakan kebutuhan/i })).toHaveFocus();
```

Add separate tests for quick-topic replies, manual messages, whitespace rejection, the 500-character limit, backdrop/button closing, and the floating mascot becoming available only after the observer reports the inline trigger above the viewport.

- [ ] **Step 2: Run the UI tests and verify RED**

Run: `npm test -- tests/gov-agent-ui.test.tsx`

Expected: FAIL because `components/gov-agent` does not exist.

- [ ] **Step 3: Implement the minimal interaction shell**

Implement `GovAgent` as a client component. Keep `isOpen`, `messages`, `isTyping`, `hasPassedChat`, and `lastTrigger` state/ref locally. Use a single `openAgent(trigger?)` callback for inline and floating triggers. Observe the hero chat using `IntersectionObserver`; set `hasPassedChat` only when `boundingClientRect.bottom < 0`. Lock `document.body.style.overflow`, focus the textarea on open, restore focus on close, and clean up observer/timers/effects.

Implement `GovAgentDialog` with `role="dialog"`, `aria-modal="true"`, an accessible title, a backdrop close target, close button, focusable quick-topic buttons, message list with `aria-live="polite"`, textarea `maxLength={500}`, character count, simulated attachment button, and send button. Trap Tab/Shift+Tab within the dialog and close on Escape.

Implement `FloatingAgent` as a labeled button with mascot image and tooltip. Render it only when `hasPassedChat && !isOpen`.

- [ ] **Step 4: Verify GREEN**

Run: `npm test -- tests/gov-agent-ui.test.tsx`

Expected: all interaction tests PASS without React act warnings.

- [ ] **Step 5: Commit the interaction shell**

```bash
git add components/gov-agent.tsx components/gov-agent-dialog.tsx components/floating-agent.tsx components/icons.tsx tests/gov-agent-ui.test.tsx
git commit -m "feat: add accessible Gov-Agent chat interactions"
```

### Task 4: Compose the institutional homepage and responsive visual system

**Files:**
- Create: `app/page.tsx`
- Create: `app/globals.css`
- Create: `components/site-header.tsx`
- Create: `components/hero.tsx`
- Create: `components/service-sections.tsx`
- Create: `tests/home-page.test.tsx`

**Interfaces:**
- Consumes: `GovAgent` render-prop API and public image paths.
- Produces: the complete responsive page matching the approved design and visual concept.

- [ ] **Step 1: Write the failing page-content test**

Create `tests/home-page.test.tsx` and mock `next/image` to render a plain image. Assert that `<Home />` exposes the Pemkab identity, heading “Melayani Bojonegoro, Lebih Dekat”, inline chat control, six popular service cards, and a footer/data-safety statement.

- [ ] **Step 2: Run the page test and verify RED**

Run: `npm test -- tests/home-page.test.tsx`

Expected: FAIL because the page components and approved heading do not exist.

- [ ] **Step 3: Build the page components**

Create a `SiteHeader` with the complete original menu structure, transparent desktop treatment, and an accessible client-side mobile navigation toggle. Create `Hero` with the official crest, “SELAMAT DATANG DI SITUS RESMI”, “PEMKAB BOJONEGORO”, and the landmark stage. Place the inline Gov-Agent button immediately after the hero in normal document flow and connect it to `heroChatRef`/`openAgent`. Create `ServiceSections` with popular-service cards and a concise information band.

Compose them in `app/page.tsx`:

```tsx
export default function Home() {
  return (
    <GovAgent>
      {({ openAgent, heroChatRef }) => (
        <main>
          <Hero openAgent={openAgent} heroChatRef={heroChatRef} />
          <ServiceSections />
        </main>
      )}
    </GovAgent>
  );
}
```

- [ ] **Step 4: Implement the visual tokens and responsive CSS**

In `app/globals.css`, define institutional navy/blue/cyan, cool-white, text, border, shadow, radius, container, and motion tokens. Match the concept with a light atmospheric hero, transparent navigation, strong dark-navy display type, a landmark illustration anchored to the bottom, a glass-like chat bar after the hero, an `88vw × 86dvh` desktop dialog, and mobile-safe `calc(100vw - 24px) × calc(100dvh - 24px)` dialog sizing. Add focus-visible rings, body/dialog overflow rules, message styling, service-card hover states, the mascot entrance, and a reduced-motion media query.

- [ ] **Step 5: Verify unit tests, lint, and production build**

Run:

```bash
npm test
npm run lint
npm run build
```

Expected: all tests PASS, ESLint reports no errors, and Next.js completes a production build.

- [ ] **Step 6: Commit the complete page**

```bash
git add app components tests
git commit -m "feat: build Pemkab Bojonegoro Gov-Agent homepage"
```

### Task 5: Browser interaction and visual fidelity verification

**Files:**
- Create: `tests/e2e/gov-agent.spec.ts`
- Modify: implementation files only if QA identifies mismatches.
- Remove: temporary screenshots and browser artifacts after verification.

**Interfaces:**
- Consumes: the production-complete page and accepted concept.
- Produces: verified desktop/mobile behavior and an agency-signoff visual match.

- [ ] **Step 1: Write the failing end-to-end interaction test**

Create a Playwright test that visits `/`, opens the dialog from the hero chat, verifies its desktop bounding box is within 5% of 88% viewport width and 86% viewport height, selects “Persyaratan KTP”, sends a manual message, closes with Escape, scrolls beyond the hero chat, verifies the floating mascot, and reopens the same dialog. Add a mobile project assertion that the dialog remains inside the viewport and no horizontal overflow exists.

- [ ] **Step 2: Run the e2e test and verify RED**

Run the dev server and execute `npx playwright test tests/e2e/gov-agent.spec.ts`.

Expected: the first run fails until Playwright config/server wiring and all locators/size constraints are satisfied.

- [ ] **Step 3: Complete Playwright wiring and make the test GREEN**

Add the minimal Playwright configuration with Chromium desktop and mobile viewport projects plus `webServer: { command: "npm run dev", url: "http://127.0.0.1:3000", reuseExistingServer: true }`. Fix only concrete behavior or layout mismatches found by the test.

- [ ] **Step 4: Perform visual comparison**

Capture fresh browser screenshots at 1440×1000 for the closed and open-dialog states and at 390×844 for mobile. Inspect the accepted concept and latest browser screenshot with `view_image`. Compare hierarchy, container width, typography, landmark placement, overlay size, topic-card density, mascot visibility, and overflow. Iterate until the implementation would receive agency sign-off.

- [ ] **Step 5: Run final verification**

Run:

```bash
npm test
npm run lint
npm run build
npx playwright test
git diff --check
git status --short
```

Expected: all commands succeed; `git status --short` shows only known user-owned README/legacy-site changes plus intended implementation changes, with no temporary QA artifacts.

- [ ] **Step 6: Commit QA changes**

```bash
git add playwright.config.ts tests/e2e app components lib
git commit -m "test: verify responsive Gov-Agent experience"
```
