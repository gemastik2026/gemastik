# Platform Global Audit Design

**Date:** 2026-08-12  
**Status:** Approved design  
**Application:** `systems/platform/web`  
**Visual source of truth:** `systems/platform/web/atlassian.design.md`

## Objective

Add a full audit explorer at `/platform/audit` that lets a Platform admin view
Platform-owned and institution-owned administrative activity in one place. Keep
the existing workspace audit explorer restricted to the institution derived
from the signed-in administrator's verified active membership.

## Product Decisions

1. `/platform/audit` is a new read-only management page available only to a
   verified `platform_admin`.
2. Its default view contains audit events from every institution and events
   whose `institution_id` is null, ordered newest first.
3. The Platform page identifies every event owner as `Platform`, the canonical
   institution name, or the safe fallback `Instansi tidak tersedia`.
4. The Platform page adds an owner column and an owner filter. The filter
   choices are `Semua pemilik`, `Platform`, and institution names ordered
   alphabetically.
5. Existing actor, action, object, result, start-time, and end-time filters are
   retained. Active filters, including owner, remain present during cursor
   pagination.
6. `/workspace/[institutionSlug]/audit` keeps its existing owner-implicit UI
   and never exposes an owner selector or cross-institution result.
7. Both pages share audit presentation and filter primitives. Platform and
   workspace data readers retain separate authorization boundaries.
8. This change does not alter audit creation, retention, metadata sanitation,
   or mutation behavior.

## Routes and Navigation

Add `Audit` to the Platform sidebar at `/platform/audit`, using the existing
audit navigation icon. The route uses the existing Platform management layout,
which performs Platform-admin authorization before rendering its children.
The page service also authorizes its supplied verified actor before starting
any cross-owner query, so authorization remains explicit at the data boundary.

The Platform page header is `Audit aktivitas`. Its description states that the
read-only history covers Platform and all institutions. The existing workspace
page title remains unchanged, and its description continues to state that the
history belongs to the current workspace.

The management breadcrumbs recognize `/platform/audit` as `Audit` and link its
parent to the Platform summary.

## Authorization and Scope

### Platform reader

The Platform audit reader accepts a `VerifiedActor` and raw search parameters.
It calls the existing Platform authorization function before invoking its query
dependency. The default server query uses the server-owned administrative
Supabase client because authenticated RLS intentionally exposes an institution
member only to rows belonging to that member's institution.

No owner filter means no `institution_id` predicate and therefore includes all
institution-owned and Platform-owned rows. `owner=platform` adds an
`institution_id is null` predicate. A validated institution UUID adds an exact
`institution_id = <uuid>` predicate. Any unsupported owner value is normalized
to the safe unfiltered Platform default; it is never forwarded as a raw
PostgREST expression.

### Workspace reader

The workspace reader remains institution-admin-only. It derives
`institutionId` by authorizing the route slug against the actor's active
membership and always applies an exact `institution_id` predicate. It does not
accept an owner search parameter. A Platform admin remains unable to enter the
workspace audit reader merely by holding or constructing an institution slug.

The existing database policy that allows authenticated users to select only
their active institution's audit rows remains unchanged and continues to act
as a defense-in-depth integration boundary.

## Query and View Model

The shared audit filter parser continues to validate the current fields and a
maximum page size of 100. Platform mode additionally parses the owner sentinel
or UUID. Cursor validation and deterministic ordering remain `created_at`
followed by numeric `id`; forward and previous pagination preserve the same
stable ordering and all active filter values.

Both readers select only the fields already needed by the full explorer:
event ID, institution ID where required for Platform owner resolution, actor,
action, object type and ID, result, creation time, metadata, and the actor's
safe profile label. Audit metadata passes through `sanitizeAuditMetadata`
before entering the view model.

The Platform reader resolves the unique non-null institution IDs present in a
page through one bounded institutions-table lookup. It maps null ownership to
`Platform`. A referenced institution that is absent from the lookup maps to
`Instansi tidak tersedia`; its UUID is not used as display text. The owner
filter options are loaded as a separate minimal `id,name` projection and sorted
by canonical name. An empty institution catalog still permits Platform-only
and all-owner audit views.

The shared `AuditListItem` has an optional owner label. Platform results always
set it. Workspace results omit it, preventing workspace presentation from
depending on or inferring another owner.

## Shared Component Behavior

The current audit explorer remains the shared composition for filters, active
filter chips, results, metadata details, empty states, and cursor pagination.
Its Platform-specific inputs are optional:

- owner filter options and the current owner value;
- a flag or equivalent explicit prop to show event ownership;
- Platform results whose items carry an owner label.

In Platform mode the desktop table adds a `Pemilik` column. The responsive
mobile event card renders `Pemilik` as explicit textual metadata. In workspace
mode neither surface renders owner information, and the current columns remain
unchanged.

The owner control is a labeled select rather than free text. `Semua pemilik`
is the default option, followed by `Platform`, then canonical institution names
in alphabetical order. The active-filter area renders the owner label a user
recognizes, not the underlying UUID. Removing its chip clears the cursor and
returns to the all-owner Platform view.

If a query succeeds with no events, the page distinguishes an unfiltered empty
history (`Belum ada aktivitas`) from filtered results with no match
(`Tidak ada aktivitas yang cocok`). Metadata remains accessible through the
existing sheet and is never expanded by default.

## Atlassian Visual Contract

`systems/platform/web/atlassian.design.md` is the visual source of truth. The
audit page must use the existing `management-theme` semantic token layer and
shared shadcn primitives rather than adding local hex values, shadows, font
families, or arbitrary radii.

The relevant rules are:

- use the white canvas, near-black primary ink, and navy headings;
- reserve Atlassian Blue `#1868db` for the primary filter action, interactive
  links, selected/focus states, and focus indicators;
- use hairline borders instead of decorative shadows for content elevation;
- use 20px rounded content surfaces and compact, near-square form controls;
- use pill geometry only for buttons, chips, and status badges, never tables or
  content cards;
- retain Inter/system fonts as the available Charlie-compatible fallback;
- use the existing 32px desktop content padding, 24px sibling gaps, and
  responsive management-canvas spacing;
- express success and failure with semantic text plus badge labels, not color
  alone;
- introduce no dark promotional band, gradient, or chart color on this
  operational page.

The results table remains a quiet white management surface with a hairline
separator hierarchy. On small screens it becomes the existing 20px-radius,
hairline-bordered event cards. Long actions, actor names, institution names,
object identifiers, and timestamps wrap or remain inside the component's own
horizontal overflow region; they must not widen the management canvas.

## Error Handling

- Platform authorization failure occurs before any audit or institution query.
- Audit query failure produces the existing safe page error and never renders a
  raw Supabase error.
- Institution-name lookup failure fails the Platform audit page safely rather
  than rendering untrusted identifiers as owner names.
- A missing institution row in an otherwise successful lookup uses
  `Instansi tidak tersedia` without failing the page.
- Invalid timestamps, actor IDs, limits, and cursors continue to use the current
  validated parser behavior.
- Unexpected result strings retain a neutral textual treatment; only known
  success/failure values receive their semantic styling.
- Metadata sanitation remains recursive and excludes sensitive credentials,
  prompts, transcripts, document contents, and unsafe upstream text.

## Accessibility and Responsive Behavior

- The owner select has a persistent visible label and keyboard-operable options.
- Desktop results retain a named semantic table with scoped column headers.
- Mobile results retain a named collection of event cards and explicit field
  labels for owner information.
- Status badges include readable Indonesian text in addition to color.
- Active filter removal links have filter-specific accessible names.
- Focus indicators use the management brand token and remain visible against
  the white canvas.
- At desktop widths the shared sidebar inset continues to constrain the audit
  table to the available viewport. At narrow widths the filter grid stacks and
  results use cards without document-level horizontal scrolling.
- No new motion is required; existing reduced-motion behavior is preserved.

## Testing Strategy

### Service and unit tests

- A Platform actor is authorized before its query dependency runs.
- A non-Platform actor is rejected without any query.
- The default Platform request returns Platform-owned and institution-owned
  events.
- `owner=platform` applies a null-owner query and an institution UUID applies
  only that exact owner.
- Platform results use `Platform`, canonical institution names, and the safe
  unresolved fallback correctly.
- Owner options are canonical and alphabetically ordered.
- Owner, existing filters, and valid cursors are parsed and preserved; malformed
  cursors remain harmless.
- Workspace queries still derive their only institution ID from verified
  membership and ignore any attempted owner expansion.
- Audit metadata remains sanitized and actor-profile fallback remains safe.

### Component tests

- Platform mode renders the labeled owner select, desktop owner column, and
  mobile owner field.
- Workspace mode renders none of those Platform-only elements.
- The Platform owner chip displays `Platform` or the institution name rather
  than a UUID and removes only its own filter.
- Empty and filtered-empty states remain distinct.
- Pagination URLs preserve every current filter including owner.
- The table/card status and metadata controls retain accessible names.

### Integration and browser verification

- Existing Supabase integration coverage continues to prove that an institution
  administrator can select only their institution's audit rows.
- Targeted Vitest suites, lint, typecheck, and a production build pass.
- When the authenticated local browser environment is available, verify
  `/platform/audit` and one workspace audit page at desktop and mobile widths,
  including filters, owner labels, metadata sheet, pagination, keyboard focus,
  console health, and absence of document-level horizontal overflow.
- Compare rendered colors, typography, border/radius language, spacing, and
  control hierarchy against `systems/platform/web/atlassian.design.md`.

## Acceptance Criteria

1. The Platform sidebar exposes an `Audit` destination at `/platform/audit`.
2. Only a verified Platform admin can load the cross-owner audit explorer.
3. The default Platform view includes both null-owned Platform events and
   events from every institution.
4. Every Platform result displays `Platform`, the canonical institution name,
   or `Instansi tidak tersedia` as its owner.
5. A Platform admin can filter by all owners, Platform only, or one institution,
   and the filter survives cursor pagination.
6. Existing actor, action, object, result, and date filters keep working.
7. A workspace audit page displays only events for the institution derived from
   the current verified membership and exposes no owner selector.
8. Metadata remains sanitized and no credential, private content, untrusted
   endpoint, raw database error, or hidden owner identifier is introduced.
9. Desktop and mobile presentation follow the Atlassian visual contract through
   the existing management tokens and shared components, with no document-level
   horizontal overflow.
10. Relevant automated tests and static/build verification pass.

## Out of Scope

- Audit export, analytics, charts, trends, retention controls, or deletion.
- Free-text institution search, multi-owner selection, or saved filters.
- Changes to audit event production, schema, database policies, or retention.
- Displaying audit metadata directly in the summary activity feed.
- Giving Platform admins access through workspace audit routes.
- A broad redesign of management pages or replacement of the existing
  `management-theme` token system.
