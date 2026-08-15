# PPID Admin Redesign Design

**Date:** 2026-08-15
**Status:** Awaiting written-spec review
**Design system:** [`ppid.design.md`](../../../ppid.design.md)

## Objective

Redesign the entire PPID web interface as an internal administration system. Remove the public-facing pages, preserve every existing administration workflow and API contract, and make `ppid.design.md` the visual source of truth. Use shadcn/ui as the component foundation without allowing its defaults to override the PPID design language.

## Scope

### Included

- Remove the public layout and the public home, application, objection, archive, and status-check pages from the frontend.
- Make `/` session-aware: authenticated users go to `/admin`; unauthenticated users go to `/admin/login`.
- Redirect former public frontend URLs to `/`, which then applies the session-aware destination.
- Redesign login, the admin shell, dashboard, application queues and history, objection queues and history, and both detail workflows.
- Preserve authentication, searching, pagination, document downloads, approval, rejection, and objection-response behavior.
- Create a coherent set of reusable admin presentation components using shadcn/ui primitives.
- Add route/authentication coverage and responsive visual QA for the redesigned frontend.

### Excluded

- Removing or changing public API endpoints.
- Changing database schemas, API payloads, business rules, permissions, or the MCP/integration plane.
- Adding new admin capabilities or changing workflow states.
- Adding a dark theme; `ppid.design.md` specifies a light civic interface only.

## Architecture

The React/Vite application keeps React Router, `AuthContext`, the existing API client, data types, and page-level business logic. Presentation is reorganized around a small set of reusable admin components and shadcn/ui primitives.

The route tree has three responsibilities:

1. A root session resolver waits for `AuthContext` to finish loading and then redirects to `/admin` or `/admin/login`.
2. `/admin/login` remains available only to unauthenticated users; an authenticated user is redirected to `/admin`.
3. All `/admin/*` screens stay below `ProtectedRoute`, preserving the requested destination across login.

Former public URLs resolve through the root session resolver. The public page modules and `PublicLayout` are deleted after their imports and routes are removed. Backend public endpoints remain unchanged because they are outside the requested frontend scope and may have independent consumers.

## Design-System Mapping

`ppid.design.md` is authoritative. shadcn/ui supplies accessible structure, interaction behavior, and composable primitives; its visual defaults are mapped to the PPID tokens in `src/index.css`.

### Color

- `background`: `#F8F9FA`
- `foreground`: `#191C1D`
- `card` and `popover`: `#FFFFFF`
- `primary`: `#0369A1`, following the document's component guidance for primary actions
- strong primary/active state: `#00507D`
- `primary-foreground`: `#FFFFFF`
- `secondary`: `#555F70`
- secondary container/muted surface: `#D6E0F4` or the nearest specified tonal surface by context
- `muted`: `#EDEEEF`
- `muted-foreground`: `#40474F`
- `border` and `input`: `#E5E7EB`
- `ring`: `#006399`
- `destructive`: `#BA1A1A`

Status colors are represented by semantic badge variants or dedicated semantic variables. Page components do not use raw Tailwind palette classes for color.

### Typography

Inter is the sole interface typeface and is bundled locally so rendering does not depend on an external font request. The type scale follows the named styles in `ppid.design.md`:

- Page title: 30 px/38 px, weight 600 on desktop; 24 px/32 px on narrow screens.
- Section title: 24 px/32 px, weight 600.
- Body: 16 px/24 px by default.
- Secondary body: 14 px/20 px.
- Labels: 14 px/20 px, weight 600.
- Table headers and small metadata labels: 12 px/16 px, weight 500–600.

### Shape, Spacing, and Elevation

- Controls use a 4 px radius.
- Information cards use an 8 px radius.
- Badges remain pill-shaped.
- Layout follows the eight-pixel spacing rhythm and a maximum content width of 1280 px.
- Desktop gutters are 24 px; mobile side margins are 16 px.
- Cards use a white surface and subtle one-pixel outline without a default shadow.
- Only dropdowns, dialogs, and other overlays receive the documented soft ambient shadow.

## shadcn/ui Composition

The project remains a Vite, Tailwind v4, Radix-based shadcn/ui application with Lucide icons and its current New York style. Existing primitives are reused first. Missing primitives are sourced from the official `@shadcn` registry only when required; the redesign does not overwrite or switch the project's preset.

- Navigation: `Sidebar`, `Breadcrumb`, `Collapsible`, `DropdownMenu`, and `Separator`.
- Content: `Card` using its full header/content/footer composition, `Table`, and `Badge`.
- Forms: `FieldGroup`, `Field`, `FieldLabel`, `FieldDescription`, `Input`, `Textarea`, and `InputGroup` where an action is attached to an input.
- Feedback: `Alert`, `Empty`, `Skeleton`, `Spinner`, and Sonner.
- Decisions: `Dialog` for focused workflow input and confirmation, with an accessible title and description.
- Actions: `Button` built-in variants with Lucide icons using the component icon contract.

Page code uses semantic tokens and shadcn variants rather than overriding component colors and typography. Layout classes are limited to placement, responsive behavior, and spacing. Conditional classes use the shared `cn()` helper.

## Experience Design

### Login

The login screen uses a restrained off-white background and a single centered white card. Institutional identity combines the existing Bojonegoro/PPID assets with a concise administrator label. The form has explicit labels, accessible validation, password visibility control, a full-width primary action, and an `Alert` for authentication failures. The removed public homepage is not referenced.

### Admin Shell

The shell uses a white outlined sidebar, compact sticky header, breadcrumbs, and an off-white content canvas. Navigation is grouped into Ringkasan, Permohonan, and Keberatan. Active items use the semantic primary color. The account menu and logout action remain in the sidebar footer. Content is constrained to 1280 px while the shell itself can fill the viewport.

### Dashboard

The dashboard leads with a clear page title and operational description. Metric cards show the queue and completion counts with restrained icon treatment. Activity visualization and recent requests appear in structured cards. Information hierarchy comes from tonal surfaces, borders, and type—not gradients or heavy shadows.

### Collections

Application and objection queues/history share a reusable collection pattern:

- Page header and contextual description.
- Search toolbar with an explicit label, search input, submit action, and result context.
- Desktop table with neutral header surface, strong labels, subtle row hover, status badges, and a clear detail action.
- Mobile card list containing the same essential fields without requiring horizontal scrolling.
- Pagination summary and previous/next actions.
- Skeleton rows/cards while loading, `Empty` when no records match, and retryable `Alert` on failure.

### Detail Workflows

Detail pages use a shared page header, status badge, metadata sections, document list, and action region. Labels and values use a consistent definition-list pattern. Download actions remain explicit. Pending requests expose approve/reject actions; pending objections expose the response action. Destructive or irreversible decisions remain confirmation-gated, and validation errors stay adjacent to the relevant field.

## Data Flow and Error Handling

- Existing API calls, request bodies, response types, abort behavior, URL search parameters, and pagination calculations remain intact.
- Session loading has a full-page semantic skeleton/status state instead of a custom spinner.
- Data-loading failures render an `Alert` with a retry action without discarding current query parameters.
- Submission failures remain within the decision dialog where possible and are also announced accessibly.
- Successful mutations update the current record using the existing API response and notify the administrator through Sonner.
- Expired sessions continue to clear `AuthContext` and return the user to login with the original protected destination recorded.

## Accessibility and Responsiveness

The implementation targets WCAG 2.1 AA, as required by `ppid.design.md`.

- Every input has an explicit label; invalid fields set both field-level and control-level invalid state.
- Focus indicators use the semantic ring color and remain visible against every surface.
- Navigation, menus, dialogs, password visibility, pagination, and decision actions are keyboard operable.
- Dialogs have titles and descriptions; asynchronous states are announced through appropriate status or alert roles.
- Text and status meaning do not rely on color alone.
- Interactive targets remain comfortably touchable on mobile.
- Desktop uses a 12-column-compatible 1280 px container, tablet uses 24 px margins, and mobile uses a fluid four-column-compatible layout with 16 px margins.

## Testing and Acceptance

Automated verification covers:

- `/` redirect behavior during loading, authenticated, and unauthenticated states.
- Former public routes no longer render public pages.
- Protected-route destination restoration after login.
- Existing search, pagination, download, approval, rejection, and objection-response behavior remains unchanged.
- Loading, empty, error, and success states use the intended shared components.
- `npm run lint`, `npm run typecheck`, `npm run test`, and `npm run build` pass for `systems/ppid/web`.

Responsive QA covers representative pages at mobile, tablet, and desktop widths. It checks layout overflow, table-to-card adaptation, sidebar behavior, keyboard focus, modal composition, logo rendering, visual hierarchy, and fidelity to the colors, typography, spacing, shape, and elevation rules in `ppid.design.md`.

## Acceptance Criteria

1. No public-facing frontend page remains reachable.
2. `/` routes users according to authentication state.
3. All current admin workflows and API contracts behave as before.
4. The interface consistently uses Inter and the exact PPID semantic token mapping.
5. Cards, controls, badges, grids, spacing, and overlays follow `ppid.design.md`.
6. shadcn/ui primitives are composed according to the project's Radix base and are not restyled with raw page-level colors.
7. Desktop, tablet, and mobile layouts remain usable without hidden core actions or unintended overflow.
8. The web package passes its lint, typecheck, test, and production-build checks.
