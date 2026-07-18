# Original Landing Background Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the recreated hero illustration with the original 1920 × 601 Pemkab Bojonegoro header artwork while preserving the existing landing-page content and behavior.

**Architecture:** Keep the `Hero` component unchanged and serve the verified official PNG as a local static asset. Update only the hero background URL and responsive sizing in the global stylesheet, with a filesystem contract test guarding the asset identity and CSS reference.

**Tech Stack:** Next.js 16, React 19, CSS, Vitest, Node.js filesystem and crypto APIs

## Global Constraints

- Store the official artwork locally as `public/images/bg-header-original.png`.
- Preserve the original PNG bytes: 1920 × 601, SHA-256 `eb36416f27a87a112642e301d5b5ad52c48ba33dbe62ab4f438a058a129b0f60`.
- Keep the image bottom-centered, non-repeating, and rendered at `100% auto` without recreating, recoloring, cropping, or compressing it.
- Do not change hero copy, logo, spacing, component markup, or Gov-Agent behavior.
- Do not remove `public/images/bojonegoro-landmarks.png`.

---

## File Structure

- Create `public/images/bg-header-original.png`: immutable local copy of the official header illustration.
- Modify `app/globals.css`: select the official asset and keep its complete composition at responsive widths.
- Modify `tests/project-contract.test.ts`: verify the asset exists, its bytes match the official source, and the hero stylesheet references it.

### Task 1: Guard and Install the Original Hero Artwork

**Files:**
- Create: `public/images/bg-header-original.png`
- Modify: `app/globals.css:171-180,1061-1064,1109-1112,1277-1280`
- Test: `tests/project-contract.test.ts`

**Interfaces:**
- Consumes: the archived stylesheet reference `/portal/assets/img/bg-header.png` and the verified official SHA-256 digest.
- Produces: the static URL `/images/bg-header-original.png` consumed by `.official-hero`.

- [ ] **Step 1: Write the failing contract tests**

Replace `tests/project-contract.test.ts` with:

```ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Next.js project contract", () => {
  it("provides the public identity assets", () => {
    const root = process.cwd();

    for (const file of [
      "public/images/pemkab-logo.png",
      "public/images/bojonegoro-landmarks.png",
      "public/images/bg-header-original.png",
      "public/images/gov-agent-mascot.png",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
  });

  it("uses the verified original artwork for the landing hero", () => {
    const root = process.cwd();
    const asset = fs.readFileSync(
      path.join(root, "public/images/bg-header-original.png"),
    );
    const stylesheet = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");

    expect(crypto.createHash("sha256").update(asset).digest("hex")).toBe(
      "eb36416f27a87a112642e301d5b5ad52c48ba33dbe62ab4f438a058a129b0f60",
    );
    expect(stylesheet).toContain(
      'background-image: url("/images/bg-header-original.png");',
    );
  });
});
```

- [ ] **Step 2: Run the contract test and verify it fails**

Run: `npm test -- tests/project-contract.test.ts`

Expected: FAIL because `public/images/bg-header-original.png` does not exist and the stylesheet still references `/images/bojonegoro-landmarks.png`.

- [ ] **Step 3: Download and verify the official asset**

Run:

```bash
curl --insecure --location --fail --silent --show-error \
  'https://bojonegorokab.go.id/portal/assets/img/bg-header.png' \
  --output public/images/bg-header-original.png
sha256sum public/images/bg-header-original.png
file public/images/bg-header-original.png
```

Expected:

```text
eb36416f27a87a112642e301d5b5ad52c48ba33dbe62ab4f438a058a129b0f60  public/images/bg-header-original.png
public/images/bg-header-original.png: PNG image data, 1920 x 601, 8-bit/color RGBA, non-interlaced
```

The insecure transport flag is limited to this public source whose server certificate chain is incomplete; the pinned SHA-256 digest verifies the downloaded bytes before use.

- [ ] **Step 4: Point the hero to the original asset**

In `app/globals.css`, change the base hero declaration to:

```css
.official-hero {
  position: relative;
  min-height: min(820px, 92dvh);
  overflow: hidden;
  background-color: var(--hero-bg);
  background-image: url("/images/bg-header-original.png");
  background-repeat: no-repeat;
  background-position: center bottom;
  background-size: 100% auto;
}
```

Remove only these three responsive overrides so all viewports inherit the original `100% auto` rule:

```css
background-size: auto 66%;
background-size: auto 55%;
background-size: auto 49%;
```

Keep each media query's existing `min-height` and identity spacing unchanged.

- [ ] **Step 5: Run the focused contract test and verify it passes**

Run: `npm test -- tests/project-contract.test.ts`

Expected: 2 tests PASS.

- [ ] **Step 6: Run full automated verification**

Run:

```bash
npm test
npm run lint
npm run build
```

Expected: all Vitest tests pass, ESLint exits with code 0, and the Next.js production build completes successfully.

- [ ] **Step 7: Inspect the rendered desktop and mobile hero**

Run the development server with `npm run dev`, capture the page at 1440 × 900 and 390 × 844, and confirm:

- the official illustration is sharp and bottom-aligned;
- the complete artwork remains visible within the viewport width;
- the neutral background shows through transparent areas;
- the navbar, identity, and Gov-Agent entry remain readable and interactive.

Expected: no overlap or regression in hero content at either viewport.

- [ ] **Step 8: Commit the implementation**

```bash
git add public/images/bg-header-original.png app/globals.css tests/project-contract.test.ts
git commit -m "feat: use original Pemkab landing background"
```
