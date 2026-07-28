# Firecrawl UI Manual Playground Design

**Date:** 2026-07-30  
**Status:** Superseded by `2026-07-31-react-firecrawl-scrape-jobs-design.md`
**Scope:** Replace the PPID web-scraping management page with a minimal fork of
`obeone/firecrawl-ui` for manual Scrape, Crawl, and Map operations. The UI runs
inside the existing Next platform container and saves successful content as
reviewable knowledge candidates.

## Objective

Institution administrators need a simple, manual Firecrawl playground at
`/workspace/[institutionSlug]/knowledge/web-scraping`. It should retain the
interaction model of the upstream Firecrawl UI while continuing to enforce the
platform's tenant isolation, public-URL policy, candidate review, and knowledge
promotion rules.

The route is no longer a configuration/schedule/run-management surface. It
performs one-off requests only.

## User Experience

The fork preserves the upstream two-panel request-and-result experience with
only the following intentional visual and navigation changes:

- Remove the Firecrawl logo and wordmark from the left side of the navigation.
- Keep only **Scrape**, **Crawl**, and **Map** navigation entries.
- Remove **Extract**, **Search**, their routes, and their supporting UI.
- Replace the upstream aurora/light background with the platform's grey design
  palette.
- Do not add PPID branding, cards, controls, dashboards, configuration lists,
  schedules, or custom status panels to the playground.

The resulting UI otherwise retains upstream form structure, result rendering,
and interactions. There is no API-key or custom-base-URL settings screen:
platform routing supplies the only supported API boundary.

## Supported Operations

### Scrape

An administrator submits one public URL. After Firecrawl completes and the
platform persists the result, it becomes a candidate in the existing knowledge
review lifecycle. It is not serving knowledge until an administrator promotes
it through the existing review mechanism.

### Crawl

An administrator submits a seed URL and supported crawl boundaries. Each
successfully acquired page becomes an independently reviewable candidate. The
platform reports normal upstream-style progress and request errors in the
playground.

### Map

An administrator discovers eligible URLs from a seed URL. The map response is
persisted as discovery data, but it does not create content candidates or affect
knowledge. Administrators select discovered URLs and run Scrape to acquire them
as candidates.

## Architecture and Data Flow

```text
Institution administrator
  -> Next route: /workspace/[institutionSlug]/knowledge/web-scraping
  -> bundled Firecrawl UI fork (same Next platform container)
  -> same-origin, authenticated Next API adapter
  -> existing platform validation, authorization, and scraping boundary
  -> Firecrawl over the internal AI-plane tunnel
  -> persisted candidate/discovery records
  -> existing review and promotion lifecycle
```

The browser never connects to Firecrawl directly and never sees a Firecrawl API
key, the internal tunnel address, or a configurable upstream base URL. The
Next adapter authorizes the institution administrator, derives the institution
scope server-side, applies the existing public-URL and crawl-limit policies,
and invokes the platform-owned scraping path.

The adapter must preserve the existing candidate and promotion boundaries. A
success response for Scrape or Crawl is returned only after the acquired output
has been durably recorded as a candidate. A Map response is returned only after
its discovery data has been recorded.

## Deployment

The fork is a source dependency within the platform repository, pinned to a
specific upstream commit. It is built into static assets as part of the existing
Next platform image build and served by that same running container. No Vue
development server, standalone Nginx service, iframe, browser-side Firecrawl
configuration, or additional deployment/container is introduced.

The Next route delivers the bundled app and its static assets; same-origin Next
endpoints provide its API adapter. Existing platform authentication cookies
therefore apply without cross-origin configuration.

## Removal of Existing Management UI

The route completely replaces the visible configuration-management experience.
The UI must remove links and rendering for scheduled configurations, historical
runs, pause/resume/disable actions, and the configuration wizard. Existing
stored configurations and historical data are out of scope for migration or
deletion; they are simply no longer exposed from this route. No new scheduled
or recurring scraping flow is introduced.

## Errors and Security

- The existing authorization, institution isolation, URL allow-listing, SSRF
  defenses, and crawl/document limits remain server-enforced.
- Firecrawl failures are rendered using the upstream interaction pattern.
- A persistence failure after Firecrawl acquisition makes the request fail with
  an explicit safe message that the result was not added to the review queue.
  The UI must never imply that a result is promotable when durable candidate
  storage failed.
- The fork must not retain upstream localStorage configuration for API keys or
  API base URLs.
- Extract and Search must be unavailable in UI navigation and unsupported by
  the PPID adapter routes.

## Testing and Verification

- Build the bundled fork as part of the existing Next platform container image.
- Run its applicable typecheck/lint and the platform typecheck.
- Test the adapter authorization, institution scoping, URL/crawl policy, and
  durable candidate/discovery persistence contracts.
- Add Playwright coverage for the authenticated route that verifies:
  - only Scrape, Crawl, and Map appear;
  - no Firecrawl logo/wordmark, Extract, Search, API key, or base-URL settings
    are visible;
  - the grey platform background is active;
  - a successful Scrape creates a review candidate;
  - a successful Crawl creates independently reviewable candidates; and
  - Map persists discovery only and does not create content candidates before a
    selected URL is scraped.

## Non-Goals

- Rebuilding the Firecrawl interface in React.
- Running the upstream UI as a separate container, direct browser client, or
  iframe.
- Exposing Firecrawl credentials or an arbitrary API URL to administrators.
- Supporting Extract, Search, scheduled jobs, configuration management, or
  authenticated/private-web scraping.
- Changing the existing candidate-review or knowledge-promotion lifecycle.
