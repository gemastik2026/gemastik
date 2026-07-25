# Workspace Singleton Agent and Web Scraping Design

**Date:** 2026-07-25  
**Status:** Approved for planning  
**Scope:** Platform workspace agent model and web-scraping configuration wizard

## Goal

Each workspace (institution) has exactly one agent. The agent is created with the
same name as its institution, may later be renamed, and is the implicit target of
all web-scraping configurations in that workspace.

This removes the invalid UUID failure caused by the scraping wizard submitting an
empty `targetAgentId` when its server page supplied no agent options.

## Decisions

- The database, not the UI alone, enforces one agent per workspace.
- Existing agents are not retained. Each existing workspace receives a new,
  empty default agent named after the institution.
- Agent-owned data is reset with the removed agents, including skills, versions,
  scenarios, conversations, and agent-specific index mappings.
- Existing web-scrape configurations are retained and repointed to the new
  workspace agent before old agents are deleted. Their runs and candidates stay
  available.
- A workspace may never be created without its default agent. An insert trigger
  on `institutions` creates it using the institution creator as `created_by` and
  `updated_by`.
- The agent name length is aligned with the institution-name limit so the initial
  names are identical without truncation.

## Data model and migration

The migration runs atomically and performs the following sequence:

1. Create one replacement agent per existing institution using a deterministic
   mapping from institution ID to new agent ID.
2. Update `web_scrape_configs.target_agent_id` to its workspace replacement
   agent, preserving scraping configuration, runs, and candidate history.
3. Delete all pre-existing agents. Foreign-key cascades remove their dependent
   agent data.
4. Add a unique constraint/index on `agents.institution_id`.
5. Add an `AFTER INSERT` trigger on `institutions` that inserts its one default
   agent with the institution name and creator IDs.

The migration must use explicit foreign-key-aware ordering: web-scrape configs
currently use a restrictive target-agent reference and therefore must be
repointed before deleting old agents.

The application-level create-agent action is removed/disabled as a defense in
depth measure; the database uniqueness constraint remains the authoritative
guard.

## Workspace agent experience

- The Agent & Skill entry point resolves the workspace's only agent and presents
  its editor directly.
- It no longer has a create-agent action or an empty state.
- Existing routes containing an agent ID remain scoped and validate that ID, so
  old bookmarks cannot access another workspace's agent.
- Editing the one agent, its skills, and its name keeps the current draft-save
  and optimistic-locking behavior.

## Scraping data flow

```text
workspace request
  -> authorize workspace administrator
  -> load exactly one workspace agent
  -> server adds targetAgentId to validated config
  -> create_web_scrape_config RPC
```

`targetAgentId` is removed from the browser-facing wizard input. The server
derives it after authorization, so clients cannot choose or spoof an agent.
Unexpected missing or duplicate agent records are reported as a clear invariant
failure instead of surfacing the raw Zod `Invalid UUID` message.

## Scraping wizard

The wizard remains progressive (basic, scope, limits, review) but shows controls
that correspond to the selected operation. Common controls include a name,
operation description, URL/domain scope, path filters, public-only mode, and
review summary.

| Operation | Required input | Relevant options |
| --- | --- | --- |
| Scrape | One seed URL | Asset types, maximum document size, noise selectors, retention |
| Batch Scrape | One or more explicit URLs | Maximum items, asset types, maximum document size, noise selectors, retention |
| Map | One seed URL and at least one discovery bound | Allowed domains, include/exclude paths, pages/depth/items/date bounds, retention |
| Crawl | One seed URL and at least one crawl bound | Map options plus asset types, document size, schedule, timezone, and retention |

The UI provides add/remove controls for multi-value fields (URLs, domains,
paths, selectors, and asset types), rather than displaying inert text inputs.
Client validation uses the shared schema and labels errors by field. Server
validation remains mandatory.

## Error handling

- The wizard never submits an empty agent ID.
- URL, domain, path, selector, and collection-bound errors remain actionable at
  the field that needs correction.
- Submission errors returned by the server are displayed in the review step and
  retain user input.
- The create action rejects zero or multiple workspace agents with a domain
  error that identifies the workspace-agent invariant problem.

## Tests and verification

- Database/integration tests prove the migration creates exactly one replacement
  agent per existing workspace, reassigns scrape configs, and blocks a second
  agent.
- Institution-creation tests prove a new workspace receives exactly one agent
  named after its institution.
- Component tests prove the wizard no longer renders a target-agent control,
  includes operation-specific controls, and rejects the relevant invalid input.
- Server-action tests prove the server injects the singleton agent ID and
  produces clear invariant errors.
- Run the targeted Vitest suites, typecheck, and a rendered Playwright flow:
  create each of Scrape, Batch Scrape, Map, and Crawl configurations without an
  Invalid UUID error, including desktop and mobile visual checks.

## Non-goals

- Preserving historical agent configuration or agent-owned records during the
  migration.
- Allowing an administrator to select an alternate target agent for scraping.
- Supporting private/authenticated website scraping.
