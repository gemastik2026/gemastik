# Workspace Skills Route Clean-Cut Design

## Goal

Remove the workspace Agent management surface while keeping the singleton global agent and moving workspace Skill management to a dedicated `/skills` route.

## Context

The workspace dashboard currently renders an `Agent` count card. The workspace navigation labels its Agent route as `Skills`, but the route is nested below `/workspace/[institutionSlug]/agent`, and its Skill editor URLs contain an `agentId`. The system has one deterministic global agent identified by `GLOBAL_AGENT_ID`; the agent is still required by the runtime and persistence model.

## Design

### Workspace UI

- Remove the `Agent` count card from `WorkspaceOverview`.
- Keep the singleton agent and Skill counts available to the overview data model for readiness calculations, but do not expose agent management or an agent count in the workspace UI.
- Change the workspace navigation item to `Skills` at `/workspace/[institutionSlug]/skills`.
- Update workspace summary and onboarding copy that points users to Agent management so it points to Skills instead.
- Keep Platform Admin Skill management unchanged.

### Dedicated Skills routes

Move the workspace Skill collection and Skill Studio surfaces to these routes:

- `/workspace/[institutionSlug]/skills`
- `/workspace/[institutionSlug]/skills/new`
- `/workspace/[institutionSlug]/skills/[skillId]`

The new route handlers resolve `GLOBAL_AGENT_ID` internally. The public URL no longer carries an `agentId`, while Skill editor state and repository calls continue to use the singleton agent ID where the existing domain interfaces require it.

Workspace Skill server actions move alongside the new route and retain the existing authorization boundary (`requireInstitutionManagementContext`). Their mutation operations continue to use the existing Skill services and revalidation behavior, with paths updated to `/workspace/${institutionSlug}/skills`.

### Clean cut behavior

Delete the workspace-specific `/agent` route tree and its Agent-oriented server actions. There will be no compatibility redirect. Requests to the former workspace Agent URLs will resolve as not found because those route files no longer exist.

Do not delete the shared Agent domain, `GLOBAL_AGENT_ID`, Agent runtime, Agent database rows, or Platform Skill surfaces. Those are implementation dependencies of the singleton runtime and are outside this UI change.

### Testing

- Update shell tests to assert that workspace navigation exposes Skills at the new path and does not expose Agent management.
- Update workspace overview tests to assert new Skills copy/links and no Agent count card.
- Move/update workspace Skill page and Skill Studio tests to import the new route files and use the new base paths.
- Update source-contract and end-to-end route references from `/agent` to `/skills`.
- Add a route-level assertion that the clean-cut workspace Agent route is absent from the application source tree.

## Acceptance criteria

1. `/workspace/ppid` renders no `Agent` count card.
2. Workspace navigation contains `Skills` linking to `/workspace/ppid/skills`.
3. `/workspace/ppid/skills` loads the existing Skill collection.
4. Skill creation, editing, publishing, unpublishing, archiving, restoring, duplication, deletion, and Creator flows continue under the new route.
5. No workspace route or visible management UI remains under `/workspace/{slug}/agent`.
6. The singleton global agent and runtime behavior are unchanged.
7. Relevant unit/component tests, typecheck, lint, and rendered browser checks pass.

## Non-goals

- Changing the database schema or removing the singleton Agent record.
- Renaming the Gov-Agent citizen-facing experience.
- Changing Platform Admin Skill management.
- Adding a new Skill capability or changing Skill lifecycle semantics.
