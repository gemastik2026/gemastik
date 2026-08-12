# Platform and Institution Summary Visual Parity

**Date:** 2026-08-12  
**Status:** Approved design  
**Application:** `systems/platform/web`  
**Related design:** `2026-08-12-platform-superadmin-dashboard-design.md`

## Objective

Make the Platform and institution summary pages use one consistent visual language, with the existing institution summary as the reference. Replace the dark Platform control panel with a recent-activity section. The Platform feed covers Platform-owned and institution-owned activity, while each workspace feed remains restricted to its current institution.

This design supersedes only the dashboard presentation described in the related Platform superadmin design. Its authorization, ownership, navigation, and resource-management decisions remain unchanged.

## Product Decisions

1. The institution summary is the visual reference for both summary pages.
2. Summary sections use a white canvas, thin hairline borders, `20px` card radii, restrained status colors, and the existing management spacing tokens.
3. The dark **Pusat kendali Platform** panel is removed and is not replaced by another promotional or dark callout.
4. Platform and workspace metric cards share one presentation component. Each card has an icon beside its title and a compact definition list of counts; it does not use a large hero number, circular blue icon treatment, or footer action.
5. The Platform keeps four metric subjects: Instansi, Skills, Knowledge, and MCP. The workspace keeps Knowledge, MCP, and Skill.
6. Both summaries use the same recent-activity list component and activity-row presentation.
7. The Platform feed contains the latest eight audit events across every institution plus events whose `institution_id` is null. Each Platform row identifies its owner as the canonical institution name or `Platform`.
8. A workspace feed contains only events whose `institution_id` matches the institution derived from the verified route membership. Workspace rows do not need an owner label because their owner is implicit.
9. Activity ordering is deterministic: `created_at` descending, then `id` descending.
10. Existing sidebar navigation remains the way to open management collections; metric cards do not add or duplicate navigation actions.

## Page Composition

### Shared structure

Both pages render in the wide management frame with the following rhythm:

1. page header;
2. contextual workspace status or onboarding content, when applicable;
3. metric-card grid;
4. recent-activity section.

The Platform header remains **Ringkasan platform** and retains its generated-at status. The workspace header remains **Ringkasan workspace**. Workspace onboarding and operational guidance remains functional and uses the existing white management surfaces; visual parity does not remove tenant-specific guidance merely because Platform has no equivalent.

### Metric cards

A shared summary-card component accepts a title, icon, and two or three labeled count values. It renders the same markup and typography on both pages.

Platform values are:

- **Instansi:** Total, Aktif, Nonaktif.
- **Skills:** Total, Dipublikasikan.
- **Knowledge:** Total, Melayani runtime.
- **MCP:** Total, Sehat, Perlu perhatian.

Workspace values remain:

- **Knowledge:** Siap, Diproses, Gagal.
- **MCP:** Sehat, Terdegradasi, Tidak pasti.
- **Skill:** Dipublikasikan, Tidak dipublikasi, Diarsipkan.

Unavailable Platform aggregate values continue to render as an em dash rather than being converted to zero. Workspace counts remain numeric because the workspace service fails the page safely when its scoped collection cannot be loaded.

The grid remains responsive: one column on small screens, two columns at medium widths, and up to four columns for Platform or three for workspace at wide widths. No horizontal scrolling is introduced.

### Recent activity

The shared activity section uses a heading followed by a vertical list. Each event is a bordered white card matching the institution reference. A row displays:

- the audit action as the primary label;
- a semantic result badge using the existing `StatusBadge` mapping;
- the object type and localized timestamp as secondary metadata;
- the owner label on Platform only.

The owner label is textual and does not rely on color. `institution_id = null` maps to `Platform`. A non-null ID maps to the institution name loaded by the server. If an inconsistent historical row cannot resolve its referenced institution, it uses the safe label `Instansi tidak tersedia` rather than exposing an identifier or failing the entire feed.

Timestamps use the existing Indonesian locale and `Asia/Jakarta` time zone. The raw ISO timestamp remains in the `<time dateTime>` attribute.

If the query succeeds with no events, the section displays `Belum ada aktivitas terbaru.` inside the same light bordered surface. If the query fails, it displays `Aktivitas terbaru tidak dapat dimuat.` The failed state must not be represented as an empty feed and must not expose raw database errors.

## Component Boundaries

### Shared presentation components

Extract presentation-only components for:

- the summary metric card;
- the recent-activity list and row;
- the normalized activity item type consumed by the list.

These components do not fetch data and do not decide authorization or owner scope. The caller supplies already-authorized values. Owner display is optional so the workspace cannot accidentally infer or render cross-owner information.

### Platform dashboard service

Extend the Platform dashboard view model with an activity state whose status is `loaded`, `empty`, or `unavailable`. The server performs Platform authorization before querying audit events. It loads the newest eight events without an institution filter, collects the unique non-null institution IDs from those rows, and resolves their canonical names with one bounded institutions-table lookup. A failed institution lookup makes the activity state unavailable; a successful lookup that lacks one referenced row uses the documented unresolved fallback for that item.

The Platform activity projection is limited to `id`, `institution_id`, `action`, `object_type`, `result`, and `created_at`, plus the institution name required for display. Audit metadata, actor details, object IDs, credentials, resource content, URLs, and external errors are not returned to the dashboard component.

Metric aggregation and activity loading are independent. An activity-query failure does not discard successfully loaded metric counts.

### Workspace overview service

The existing workspace activity query remains constrained by `.eq("institution_id", institutionId)` where `institutionId` comes from the verified active membership, not from a browser field. Normalize its events into the shared activity-item shape without adding an owner label. Because the summary does not display audit metadata, its query and view model stop selecting or carrying metadata; metadata handling on the full Audit page remains unchanged.

## Data and Security Boundaries

- `/platform` continues to require `platform_admin` authorization before any cross-owner activity read.
- `/workspace/[institutionSlug]` continues to require an active institution-admin membership and uses the membership's institution ID as the only activity scope.
- No client-side owner filter determines feed authorization.
- Platform-owned audit events are identified only by a null `institution_id`; browser-provided owner labels are never trusted.
- Institution labels come from the canonical institutions table and are treated as display text.
- No database migration or new audit event is required.
- The change does not alter audit creation, retention, full audit pages, runtime composition, or resource permissions.

## Accessibility and Responsive Behavior

- The metric grid and activity list use labeled sections and semantic headings.
- Activity events are rendered as a list, not unrelated decorative cards.
- Result badges retain text and an icon in addition to semantic color.
- Owner information is readable text.
- Focus behavior remains available for any links retained elsewhere on the page.
- Cards reflow without truncating action names, owner names, or timestamps.
- Reduced-motion behavior continues to use the existing management-theme rule.

## Error Handling

- A Platform metric source may remain independently unavailable and renders `—` as today.
- A Platform activity failure renders the explicit unavailable state while metrics remain visible.
- A workspace overview service failure keeps the existing safe page-level error behavior.
- Invalid or unexpected event results use the existing neutral/unknown status presentation.
- Raw Supabase or external error text never reaches the UI.

## Testing Strategy

### Unit and service tests

- Platform dashboard activity returns the latest eight events ordered by `created_at` and `id` descending.
- Platform activity includes null-owner and institution-owned rows.
- Null-owner events are labeled `Platform`; institution events use canonical names.
- An unresolved historical institution uses `Instansi tidak tersedia`.
- Platform activity failure is represented independently from metric availability.
- Workspace activity remains filtered to the verified institution ID.
- Platform and workspace view models exclude activity metadata that is not displayed.

### Component tests

- Both pages use the shared metric-card structure.
- Platform renders four metric cards with the agreed labels and no dark control panel.
- Workspace renders three metric cards with its existing operational counts.
- Both pages render the shared recent-activity list.
- Platform rows render owner labels; workspace rows omit them.
- Empty and unavailable activity states are distinct and accessible.
- Result badges, object type, and `<time>` values render correctly.

### Browser verification

- Compare Platform and workspace summaries at desktop, tablet, and mobile widths.
- Confirm white surfaces, borders, radii, typography, and section spacing are visibly consistent.
- Confirm long action and institution names wrap without overlap.
- Run keyboard and automated accessibility checks for both routes.

Final verification includes the affected Vitest suites, lint, typecheck, production build, and targeted Playwright visual/interaction checks when the required authenticated environment is available.

## Acceptance Criteria

1. Platform and workspace summaries visibly use the institution summary's white, bordered card language.
2. The dark Platform control panel no longer renders.
3. Metric cards on both pages share one visual component while preserving their context-specific counts.
4. Platform shows the latest eight activities across Platform and all institutions.
5. Every Platform activity clearly shows `Platform`, the canonical institution name, or the safe unresolved fallback.
6. Workspace activity shows only the current verified institution's events and does not show owner labels.
7. Empty and unavailable activity states are distinguishable.
8. Activity failures do not hide successfully loaded Platform metrics.
9. No sensitive audit metadata, resource data, endpoint, credential, or raw error is exposed.
10. The layouts remain accessible and responsive without horizontal scrolling.

## Out of Scope

- Filtering, pagination, search, or infinite scrolling in the summary activity feed.
- Replacing the full workspace Audit page.
- Activity analytics, charts, trends, exports, or retention changes.
- New navigation destinations or management actions.
- Changes to audit event production or database schema.
- Redesigning management pages outside the two summary routes.
