# Original Desktop Navbar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Match the project's desktop navbar to the supplied original Pemkab Bojonegoro navbar while leaving the existing mobile menu unchanged.

**Architecture:** Keep `SiteHeader` markup and React state intact. Limit implementation changes to desktop CSS rules in `app/globals.css`, with the existing `@media (max-width: 1160px)` rules continuing to own the mobile presentation.

**Tech Stack:** Next.js 16, React 19, CSS, Vitest, Playwright

## Global Constraints

- Use `#464e6d` for normal navbar text and `#5d87ff` for the active item.
- Use a 130 px desktop navbar height and 20 px horizontal padding.
- Preserve the current breakpoint at 1160 px and all existing mobile menu behavior and styling.
- Do not add Bootstrap, dropdown contents, functional search behavior, or change navigation destinations.

---

### Task 1: Match the Desktop Navbar Styling

**Files:**
- Modify: `app/globals.css:77-170`
- Modify: `app/globals.css:976-999`
- Test: `tests/home-page.test.tsx`

**Interfaces:**
- Consumes: Existing `.site-header`, `.site-header__inner`, `.site-brand`, `.site-nav`, `.site-nav__link`, and `.site-nav__search` class names emitted by `SiteHeader`.
- Produces: Desktop navbar presentation above 1160 px; no JavaScript or component interface changes.

- [ ] **Step 1: Run the existing navbar contract test as a baseline**

Run: `npm test -- tests/home-page.test.tsx`

Expected: PASS, including `renders the institutional identity and original navigation`.

- [ ] **Step 2: Apply the original desktop dimensions and palette**

Update the desktop header rules in `app/globals.css` to use this structure and these exact source values:

```css
.site-header {
  position: absolute;
  z-index: 20;
  inset: 0 0 auto;
  height: 130px;
  background: transparent;
}

.site-header__inner {
  width: 100%;
  height: 100%;
  padding-inline: 20px;
  margin-inline: auto;
  display: flex;
  align-items: center;
}

.site-brand {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 16px;
  color: #464e6d;
  font-size: 1rem;
  font-weight: 700;
  letter-spacing: normal;
}

.site-brand img {
  width: 2em;
  height: auto;
  object-fit: contain;
}

.site-nav {
  min-width: 0;
  margin-left: auto;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0;
}

.site-nav__link {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 48px;
  padding-inline: 8px;
  color: #464e6d;
  font-size: 1rem;
  font-weight: 400;
  white-space: nowrap;
  transition: color 180ms ease;
}

.site-nav__link--active {
  color: #5d87ff;
  font-weight: 700;
}

.site-nav__link--active::after {
  position: absolute;
  content: "";
  width: 1.5em;
  height: 0.5em;
  left: 8px;
  bottom: 0;
  border-radius: 15px;
  background: #5d87ff;
}
```

Keep the existing search button and mobile menu declarations. In `@media (max-width: 1420px)`, remove desktop overrides that shrink the brand, logo, navigation gaps, or link font. Add the reference-specific wide-screen adjustment:

```css
@media (min-width: 1900px) {
  .site-brand {
    gap: 28px;
    font-size: 1.25rem;
  }

  .site-brand img {
    width: 40px;
  }

  .site-nav {
    margin-right: 34px;
  }

  .site-nav__link {
    font-size: 1.2rem;
    padding-inline: 28px;
  }

  .site-nav__link--active::after {
    left: 28px;
  }
}

@media (min-width: 1161px) {
  .site-header {
    background: var(--hero-bg);
  }
}
```

- [ ] **Step 3: Confirm desktop CSS does not alter mobile ownership**

Inspect `@media (max-width: 1160px)` and retain its existing header height, inner width, hamburger display, dropdown panel positioning, rounded panel, vertical link layout, active marker, and search layout. Only desktop declarations inherited unintentionally may be reset inside this media query.

- [ ] **Step 4: Run automated checks**

Run: `npm test -- tests/home-page.test.tsx && npm run lint`

Expected: Both commands exit 0; the existing navigation contract remains green and ESLint reports no errors.

- [ ] **Step 5: Commit the desktop navbar styling**

```bash
git add app/globals.css
git commit -m "style: match original desktop navbar"
```

### Task 2: Verify Desktop Fidelity and Mobile Preservation

**Files:**
- Verify: `app/globals.css`
- Verify: `components/site-header.tsx`

**Interfaces:**
- Consumes: Desktop styling produced by Task 1 and the existing Next.js development server.
- Produces: Visual evidence that the desktop target is matched and mobile presentation is preserved.

- [ ] **Step 1: Start the application for browser verification**

Run: `npm run dev`

Expected: Next.js reports a local URL and serves the homepage without compilation errors.

- [ ] **Step 2: Inspect the supplied desktop viewport**

Open the homepage at 1918 × 140 px and capture a screenshot. Compare it with the supplied original, checking the 130 px header height, 20 px inset, 40 px logo width, brand typography, `#464e6d` menu color, menu spacing, active blue marker, and search alignment.

- [ ] **Step 3: Inspect the preserved mobile menu**

Open the homepage at 390 × 844 px. Confirm the hamburger remains visible, opens the existing rounded menu panel, displays vertical links and the search row, closes when a navigation link is selected, and retains its current visual treatment.

- [ ] **Step 4: Run final verification**

Run: `npm test && npm run lint && npm run build`

Expected: All Vitest suites pass, ESLint exits 0, and Next.js completes a production build successfully.

### Task 3: Raise Desktop Navbar Contents

**Files:**
- Modify: `app/globals.css:990-994`

**Interfaces:**
- Consumes: Existing desktop-only `@media (min-width: 1161px)` rule.
- Produces: An 8 px upward visual offset for desktop header contents without changing header height or mobile positioning.

- [ ] **Step 1: Record the failing desktop position**

At a 1918 × 140 viewport, read `.site-header__inner.getBoundingClientRect().top` and confirm it is `0`, which does not satisfy the required visual offset of `-8`.

- [ ] **Step 2: Apply the desktop-only offset**

Add the following declaration inside the existing `@media (min-width: 1161px)` rule:

```css
.site-header__inner {
  transform: translateY(-8px);
}
```

- [ ] **Step 3: Verify desktop and mobile positions**

At 1918 px width, confirm `.site-header__inner.getBoundingClientRect().top` is `-8`. At 390 px width, confirm the same value remains `0` and the mobile menu still opens and closes.

- [ ] **Step 4: Run automated verification**

Run: `npm test && npm run lint && npm run build`

Expected: All Vitest suites pass, ESLint exits 0, and Next.js completes a production build successfully.

### Task 4: Restore Project Blue Accents

**Files:**
- Modify: `app/globals.css:138-153`

**Interfaces:**
- Consumes: Existing project tokens `--blue-600` and `--blue-500`.
- Produces: Blue active and hover accents without layout or responsive changes.

- [ ] **Step 1: Confirm the obsolete accent is present**

Run: `rg -n "#5d87ff" app/globals.css`

Expected: Matches in `.site-nav__link--active` and `.site-nav__link--active::after`.

- [ ] **Step 2: Replace only navbar accent declarations**

Use `var(--blue-600)` for `.site-nav__link--active` and keep the existing hover rule on the same token. Use `var(--blue-500)` for `.site-nav__link--active::after`.

- [ ] **Step 3: Verify obsolete navbar accents are gone**

Run: `rg -n "#5d87ff" app/globals.css`

Expected: No matches and exit status 1.

- [ ] **Step 4: Run automated verification**

Run: `npm test && npm run lint && npm run build`

Expected: All Vitest suites pass, ESLint exits 0, and Next.js completes a production build successfully.
