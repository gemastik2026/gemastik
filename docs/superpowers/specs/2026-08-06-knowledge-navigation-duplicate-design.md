# Knowledge Navigation Duplicate Fix Design

## Problem

Workspace Knowledge pages render the same `KnowledgeNavigation` twice. The
global `AdminShell` renders it for workspace paths, while the nested Knowledge
layout wraps the page in `KnowledgePortalFrame`, which renders the navigation
again. The result is two visually identical tab bars and two sets of links.

The nested frame also defaults the active tab to `sources`, so the navigation
must keep the correct active state when the current route is under
`web-scraping`.

## Decision

`KnowledgePortalFrame` is the single owner of Knowledge route navigation for
both platform and workspace portals. Remove the Knowledge-specific render from
`AdminShell`; the global shell remains responsible only for global management
navigation and chrome.

`KnowledgeNavigation` remains a client component and derives its active tab from
the current pathname when the frame does not provide an explicit override:

- paths at `<base>/web-scraping` and its descendants activate `Scrape Jobs`;
- all other paths under the Knowledge route family activate `Knowledge Items`.

This keeps the route family navigation colocated with the route-family layouts,
avoids adding route-specific knowledge logic to the global shell, and preserves
the existing platform/workspace href construction.

## Scope

- Modify `components/admin/admin-shell.tsx` to remove the duplicate render and
  unused import.
- Modify `components/knowledge/knowledge-navigation.tsx` to resolve active
  state from `usePathname` while preserving an explicit `active` override for
  deterministic component usage.
- Add regression coverage proving the shell does not render Knowledge tabs and
  the frame renders one navigation with the correct active tab for both route
  families.

No data fetching, route changes, styling changes, or dependency changes are
required.

## Verification

1. Run the focused Vitest component tests and confirm the new regression test
   fails before the implementation change.
2. Run the focused tests again after the change, then run the full web test
   suite, typecheck, lint, and production build.
3. Use Playwright against the existing local Next server at
   `http://localhost:3000` with an authenticated or fixture-supported flow when
   available. Confirm one Knowledge navigation, correct active state on both
   Knowledge Items and Scrape Jobs, no console errors, and desktop/mobile
   screenshots.
