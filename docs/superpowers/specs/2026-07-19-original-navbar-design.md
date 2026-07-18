# Original Navbar Design

## Goal

Make the project's desktop navbar visually match the supplied original Pemkab Bojonegoro navbar while preserving the project's existing mobile menu, React component, semantic navigation, and accessible controls.

## Scope

- Match the original desktop navbar's height, horizontal padding, logo and brand sizing, typography, colors, menu spacing, active state, dropdown chevrons, and search control.
- Preserve the project's current responsive breakpoint, mobile hamburger, mobile panel styling, and open/close behavior.
- Keep the current navigation labels, anchors, React state, keyboard focus behavior, and accessible labels.
- Do not add Bootstrap or implement dropdown contents; this change concerns the navbar shell and its existing controls only.

## Implementation Design

The existing `SiteHeader` component remains the owner of navigation markup and mobile open/closed state. Styling in `app/globals.css` will be adjusted using values derived from the archived original site's CSS and the supplied reference screenshot.

Desktop styling will use `#464e6d` for normal text and the project's blue palette for accents: `var(--blue-600)` (`#0b6cff`) for active and hover text, plus `var(--blue-500)` (`#2b7cff`) for the active marker. The header uses a 130 px total height and 20 px horizontal padding. At widths of at least 1900 px, the logo, brand, link spacing, and search inset will use reference-specific adjustments to reproduce the supplied screenshot. The active Beranda marker will retain the original rounded dimensions of `1.5em` wide and `0.5em` high.

The desktop header contents will be translated 8 px upward inside the unchanged 130 px header. This correction applies only above the existing 1160 px mobile breakpoint; the mobile header and menu keep their current vertical position.

At widths up to 1160 px, the current project behavior remains unchanged: horizontal navigation collapses behind the hamburger control and opens as the existing rounded vertical panel below the header. Its accessible `aria-expanded` state and close-on-link-selection behavior remain intact.

## Verification

- Preserve the existing navigation render test.
- Run the unit test suite and lint checks.
- Capture and inspect a desktop screenshot at the supplied reference dimensions, checking navbar height, outer padding, brand placement, menu spacing, active marker, and search placement.
- Inspect a viewport at or below 1160 px to confirm that the project's existing hamburger and mobile panel remain unchanged.

## Non-goals

- Adding functional dropdown menus or search behavior.
- Changing navigation destinations or page content below the navbar.
- Importing Bootstrap solely for navbar layout.
- Restyling the project's mobile navigation to match the original site.
