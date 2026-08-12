# Platform Superadmin Dashboard and Institution Workspace Isolation

**Date:** 2026-08-12  
**Status:** Approved design  
**Application:** `systems/platform/web`

## Objective

Turn `/platform` into the central superadmin dashboard for all institutions and all owner-scoped Skills, MCP connections, and Knowledge sources. Keep `/workspace/[institutionSlug]` as an institution-only management surface whose authority and visible collections are restricted to the active institution membership.

The management UI and the agent runtime have different composition rules. A workspace administrator manages only institution-owned resources. The runtime may continue composing published Platform resources with institution-owned resources according to the existing runtime policy.

## Current State

The application already has most of the required authorization primitives:

- `platform_admin` and `institution_admin` are distinct authenticated roles.
- Platform collection queries for Skills, MCP, and Knowledge can resolve all owners and filter by owner.
- Workspace management contexts derive the institution from an active membership and override collection scope to that institution.
- Resource ownership is persisted as either Platform (`owner_scope = platform`, `institution_id = null`) or Institution (`owner_scope = institution`, `institution_id` set).
- Platform mutations authorize against the resource's persisted owner; workspace mutations require the matching institution.

The visible information architecture is incomplete. `/platform` is still the institution collection rather than an overview dashboard, the institution list has no dedicated index route, Platform Knowledge is absent from the sidebar, and Platform create flows always resolve to Platform ownership rather than allowing an explicit institution owner.

## Product Decisions

1. `/platform` is the superadmin overview dashboard.
2. The institution collection moves to `/platform/institutions`; existing institution details remain under `/platform/institutions/[institutionId]`.
3. Platform Skills, MCP, and Knowledge collections show all owners, support an owner filter, label the owner on each resource, and permit lifecycle management based on persisted ownership.
4. Every Platform create flow requires an explicit owner choice: Platform or one active institution.
5. Workspace management collections show only the current institution's resources. They do not show Platform resources, even read-only.
6. Platform resources can remain available to the runtime without appearing in the workspace management UI.
7. Resource ownership is immutable after creation. Correcting the owner requires creating or duplicating into the intended owner and archiving the old resource.
8. Existing resources owned by inactive institutions remain visible to superadmins. Creating or duplicating a resource into an inactive institution and publishing an inactive institution's resource are rejected. Existing recovery actions such as unpublish, archive, and delete remain available.

## Route and Navigation Model

### Platform

| Route | Purpose |
| --- | --- |
| `/platform` | Cross-owner overview and operational attention dashboard |
| `/platform/institutions` | Search, filter, create, and manage institutions |
| `/platform/institutions/[institutionId]` | Institution metadata, administrators, invitations, and lifecycle |
| `/platform/skills` | All Skills, filterable by owner |
| `/platform/mcp` | All MCP connections, filterable by owner |
| `/platform/knowledge` | All Knowledge sources, filterable by owner |
| `/platform/health` | Detailed platform service health |

The Platform sidebar order is Ringkasan, Instansi, Skills, Knowledge, Integrasi MCP, and Kesehatan.

### Workspace

The existing `/workspace/[institutionSlug]` route family remains in place. Its sidebar continues to expose Ringkasan, Skills, Knowledge, Integrasi MCP, and Audit. No Platform owner filter or owner selector is rendered in this surface.

## Platform Dashboard

The dashboard is an operational overview rather than an analytics product. It contains:

- **Instansi:** active institution count and total institution count.
- **Skills:** published Skill count and total non-archived Skill count across all owners.
- **MCP:** healthy connection count and total enabled connection count across all owners.
- **Knowledge:** ready source count and total active source count across all owners.
- **Perlu perhatian:** counts and links for unhealthy enabled MCP connections, Knowledge sources in failure states (`parse_failed`, `index_failed`, or `failed`), Knowledge sources awaiting review, and unavailable platform services.
- **Quick navigation:** each summary or attention item links to the corresponding collection with the narrowest supported filter.

Dashboard aggregation runs server-side after `platform_admin` authorization. It returns only counts, status categories, and safe navigation targets. It must not include MCP endpoints or credentials, Knowledge content or URLs, prompts, external error bodies, or institution secrets.

Each dashboard section has an independent unavailable state. Failure to load one aggregate does not prevent the remaining dashboard from rendering. A complete authorization or profile failure still fails closed through the Platform layout.

## Visual Design

The management dashboard follows `systems/platform/web/atlassian.design.md`, adapted from its marketing vocabulary to a dense product administration surface:

- White canvas (`#ffffff`), primary ink (`#101214`), subtle ink (`#505258`), and hairline borders (`#dddee1`).
- Atlassian Blue (`#1868db`) is limited to the primary action, links, selected controls, and focus indicators; hover and pressed states use `#1558bc`.
- Inter or the documented native fallback substitutes for proprietary Charlie fonts. Product headings use weight 500 and establish hierarchy primarily through size.
- Summary and attention cards use a `20px` radius, `1px` hairline border, white surface, and no heavy shadow.
- Buttons, chips, badges, and selected tabs may use pill geometry. Inputs and engineered controls remain near-square rather than adopting the card radius.
- Desktop content uses the existing wide management frame with a responsive four-card summary grid. The grid collapses to two columns and then one column without horizontal scrolling.
- No decorative gradient, oversized marketing hero, or ornamental chart is introduced. Semantic chart colors are reserved for statuses and data categories, not general chrome.
- Every loading, empty, unavailable, warning, and failure state includes text or an icon in addition to color.

## Trusted Ownership Resolution

### Platform create flow

Owner values submitted by a browser are untrusted requests, not authorization context. A shared server-only resolver accepts one of these request shapes:

- `{ kind: "platform" }`
- `{ kind: "institution", institutionId: <uuid> }`

After requiring a trusted Platform management context, the resolver:

1. validates the request shape;
2. returns Platform scope directly for the Platform choice;
3. reloads the institution by ID for an Institution choice;
4. rejects a missing or inactive institution;
5. constructs the canonical institution scope from the database ID and slug;
6. returns a trusted target scope for the service operation.

The browser cannot supply the institution slug, actor ID, or management-context kind. Institution options shown in forms are loaded server-side. Inactive institutions may appear in collection filters but are disabled or omitted in creation selectors.

All Platform creation entry points use this resolver:

- new Skill and Skill duplication target;
- new MCP connection;
- new Knowledge file, text, or URL source;
- Platform web-scraping request and any batch/source creation that follows from it.

### Workspace create flow

Workspace routes do not accept an owner request. They resolve the target scope exclusively from the authenticated user's active `institution_admin` membership for the route slug. Any owner-like browser field is ignored or rejected by schema validation.

### Existing resource mutations

Detail and mutation services load the ownership root from the database and authorize against that persisted owner before operating:

- the Skill row owns Skill revisions and files;
- the MCP connection owns tools and credentials;
- the Knowledge space owns sources, revisions, batches, and scrape jobs.

Owner query parameters, hidden form fields, and route slugs never override persisted ownership. Platform admins may manage any valid owner. Institution admins may manage only the institution owner matching their trusted scope.

## Institution Status Rules

An inactive institution cannot enter its workspace because the membership guard requires both institution and membership status to be active.

For a superadmin viewing resources owned by an inactive institution:

- list, detail, download/export, edit of existing draft material, unpublish, archive, and delete follow their existing authorization semantics;
- create, duplicate into that owner, and publish are rejected with a stable inactive-owner failure code and a safe Indonesian message;
- saving an immutable draft revision is not considered publishing and remains permitted, allowing remediation before reactivation;
- the UI labels the owner as inactive and disables known create/publish affordances, while the server remains authoritative.

## Collection and Form Behavior

Platform collections default to **Semua pemilik** and offer Platform plus all institutions as owner filters. Inactive institution filter labels include their status. Workspace collections never expose an owner filter.

Every Platform list item and detail header shows a consistent owner label. Platform-owned items use `Platform`; institution-owned items use the canonical institution name and status. Workspace views may omit the label because their owner is implicit.

Platform create surfaces require a deliberate owner selection and show a short consequence statement: Platform resources are runtime-wide, while institution resources belong only to the selected institution. A form submission preserves non-sensitive user input when owner validation fails.

Changing collection filters never changes mutation authority. Mutation handlers reauthorize and reload the target independently.

## Authorization and Database Boundaries

The existing trusted management contexts remain the central application boundary:

- `/platform/**` requires an enabled `platform_admin` profile.
- `/workspace/[institutionSlug]/**` requires an enabled actor with an active `institution_admin` membership in the active route institution.
- Platform list access resolves to `all` or a validated owner filter.
- Workspace list access is always narrowed to the context institution, regardless of requested query values.

The application may continue using the server-only admin client after establishing a trusted context. Browser Supabase policies continue withholding tenant detail from publishable clients. Database constraints and actor-validating RPCs remain defense in depth for ownership shape, immutable ownership roots, cross-tenant rejection, and lifecycle transitions.

No authorization decision relies solely on sidebar visibility, disabled controls, a route slug, or a browser-provided owner ID.

## Audit and Error Handling

Cross-owner superadmin mutations emit audit data containing the actor ID, portal, resource type and ID, owner scope, institution ID when applicable, action, result, and stable failure code. Audit metadata excludes credentials, endpoints, Knowledge content, source URLs, uploaded file contents, and raw external errors.

Expected failures have stable, safe messages for at least:

- invalid owner selection;
- inactive institution target;
- missing or foreign resource;
- stale lifecycle state;
- unavailable aggregate or dependency;
- forbidden workspace access.

Missing and foreign resource IDs are indistinguishable to workspace actors. Platform dashboard partial failures render localized unavailable states with a retry or destination link when useful.

## Migration and Compatibility

This feature does not migrate existing resource ownership or duplicate data.

- The current `/platform` institution list moves intact to `/platform/institutions`.
- Existing `/platform/institutions/[institutionId]` links remain valid.
- Internal links, breadcrumbs, tests, and post-create redirects that currently target `/platform` for the institution collection update to `/platform/institutions`.
- No redirect from `/platform` is added because it becomes the dashboard.
- Existing Skills, MCP, Knowledge, workspace, API, storage, and runtime routes retain their public paths.
- Existing Platform-owned and institution-owned rows remain unchanged.

## Testing Strategy

### Unit tests

- Trusted Platform owner resolution accepts Platform and active canonical institutions.
- The resolver rejects malformed, missing, and inactive institution targets.
- Workspace target resolution ignores browser ownership and uses the verified membership.
- Inactive-owner create, duplicate, and publish guards fail with stable codes.
- Dashboard aggregation maps safe counts and represents partial failures without leaking raw errors.

### Service and integration tests

- A platform admin lists and mutates Platform, institution A, and institution B resources for Skills, MCP, and Knowledge.
- Institution admin A lists and mutates only institution A resources and cannot read or mutate Platform or institution B resources through management services.
- Manipulated owner filters, hidden fields, IDs, route slugs, and child IDs cannot cross ownership roots.
- Raw publishable clients retain the existing RLS boundary even though authorized server routes support cross-owner superadmin management.
- Institution deactivation immediately blocks workspace access, new owned resources, duplication, and publication without deleting existing rows.

### Route and component tests

- Platform navigation contains Ringkasan, Instansi, Skills, Knowledge, MCP, and Kesehatan with correct active states.
- `/platform` renders all four summaries and independent attention/unavailable states.
- `/platform/institutions` retains institution collection behavior and links.
- Platform collections render owner filters and owner labels.
- Every Platform creation surface renders and validates the owner selector.
- Workspace collections omit Platform resources, owner filters, and owner selectors.

### End-to-end and accessibility tests

- A superadmin creates and manages resources for Platform and two institutions entirely within `/platform`.
- An institution admin manages its own resources in `/workspace/[slug]` and cannot enter or infer another workspace.
- Inactive-institution resources remain visible to superadmins while prohibited actions fail in both UI and direct submissions.
- Keyboard navigation, visible focus, labels, contrast, responsive sidebar behavior, and one-column mobile card layout are verified.

Final verification runs the affected unit and integration suites, lint, typecheck, production build, and desktop/mobile browser QA.

## Acceptance Criteria

1. `/platform` is a useful cross-owner superadmin dashboard, not the institution list.
2. `/platform/institutions` contains the previous institution management experience.
3. Platform sidebar navigation exposes all required resource areas, including Knowledge.
4. A superadmin can list, filter, open, create for a selected active owner, and perform authorized lifecycle actions across all Skills, MCP, and Knowledge owners.
5. Every Platform resource surface clearly identifies its owner.
6. A workspace administrator can see and manage only resources owned by the current institution.
7. Platform resources remain absent from workspace management collections while existing runtime composition remains unchanged.
8. Inactive institutions cannot access workspaces, receive new/duplicated resources, or publish resources; superadmins retain safe recovery access to existing resources.
9. Owner manipulation fails at the server boundary and cross-tenant negative tests pass.
10. Existing ownership data and runtime behavior are preserved.

## Out of Scope

- Changing the public Gov-Agent experience or runtime resource-composition policy.
- Allowing institution administrators to inspect Platform-owned resources.
- Resource ownership transfer or bulk migration.
- New analytics history, charts, billing, quotas, or usage metering.
- New management roles or granular per-resource permissions.
- A general redesign of workspace pages unrelated to owner isolation.
