# Original Landing Background Design

## Goal

Replace the current recreated landing-page illustration with the original Pemkab Bojonegoro header artwork at its native quality while preserving the existing hero content and interactions.

## Source Asset

The archived original stylesheet references `/portal/assets/img/bg-header.png`. The official asset has been retrieved from that path and validated as a transparent 1920 × 601 PNG. It will be stored locally as `public/images/bg-header-original.png` so the page does not depend on the availability or TLS configuration of the remote Pemkab server at runtime.

## Implementation Design

The existing `Hero` React component and its content structure remain unchanged. Only the `.official-hero` background declaration in `app/globals.css` will switch from `/images/bojonegoro-landmarks.png` to `/images/bg-header-original.png`.

The image will remain anchored at `center bottom`, use no repetition, and render at `100% auto` on desktop to match the archived site's original CSS. Responsive rules will preserve the full illustration and avoid unnecessary upscaling on smaller viewports. The existing neutral hero background color remains visible through the PNG's transparent areas.

## Verification

- Confirm the new asset is the original 1920 × 601 PNG.
- Add or update a contract test that checks the hero stylesheet references the original local asset.
- Run the unit test suite and lint checks.
- Capture and inspect desktop and mobile screenshots, confirming that the illustration is sharp, bottom-aligned, and does not obstruct the header, institutional identity, or Gov-Agent entry.

## Non-goals

- Changing the hero copy, logo, spacing, or Gov-Agent behavior.
- Recreating, recoloring, cropping, or compressing the original artwork.
- Loading the production page's promotional carousel banners as the hero background.
- Removing the existing recreated asset unless separately requested.
