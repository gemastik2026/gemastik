# Platform Central Skills and MCP Hosted Preflight

## CLI and linked-project confirmation

- CLI version: `2.109.1` (installed via `npm install -g supabase`)
- All required subcommands confirmed: `db query`, `db dump`, `db push`, `db advisors`, `migration list`, `migration new`, `gen types`, `test db`
- Linked project: **Gemastik 2026** (Northeast Asia / Tokyo)
- Link established: `supabase link --project-ref mugmiizchsoknjxvbjxk` succeeded

## Local versus linked migration history

**Matched migrations (41):** `20260719042911` through `20260726222142` (with one outlier `20260725260000` present in both lists despite malformed timestamp).

**Remote-only migrations (11):**
`20260725233956`, `20260726013540`, `20260726050707`, `20260726051523`, `20260726051618`, `20260726095621`, `20260726154032`, `20260726154132`, `20260726174439`, `20260726182248`, `20260726182909`

**Local-only migrations (8):**
`20260726094742`, `20260726174308`, `20260726230000`, `20260726233000`, `20260727000000`, `20260727000100`, `20260727000200`

**Drift decision: Drift exists. Reconciliation is required before a new migration can be pushed.**

## Ownership columns and constraints

- `skills` already has `owner_scope public.skill_owner_scope not null default 'institution'` with `skill_owner_scope` enum (`institution`, `platform`)
- `skills` has a check constraint enforcing: `(owner_scope = 'platform' and institution_id is null) or (owner_scope = 'institution' and institution_id is not null)`
- `mcp_connections` has `institution_id uuid not null` — no `owner_scope` column yet
- `mcp_tools` has `institution_id uuid not null` — no `qualified_name` column yet
- `skill_packages`, `skill_package_revisions`, `skill_package_files`, `skill_package_cleanup_jobs` all have nullable `institution_id`

## Foreign keys and indexes

- Current MCP constraints use `institution_id` as a tenant discriminator with composite unique indexes
- No scope-aware unique indexes on MCP tables yet
- `skill-packages` bucket exists in storage (private)

## Lifecycle and MCP RPC signatures

Current RPC signatures all take `p_institution_id uuid` — none accept `p_owner_scope` and nullable `p_institution_id`:

| Function | Arguments |
|---|---|
| `commit_skill_revision` | `p_actor_id uuid, p_institution_id uuid, p_agent_id uuid, p_skill_id uuid, ...` |
| `set_skill_publication` | `p_actor_id uuid, p_institution_id uuid, p_skill_id uuid, ...` |
| `archive_skill` | `p_actor_id uuid, p_institution_id uuid, p_skill_id uuid, ...` |
| `restore_skill` | `p_actor_id uuid, p_institution_id uuid, p_skill_id uuid, ...` |
| `hard_delete_skill` | `p_actor_id uuid, p_institution_id uuid, p_skill_id uuid, ...` |
| `update_mcp_connection` | `actor_id uuid, target_institution_id uuid, connection_id uuid, ...` |
| `replace_mcp_discovery` | `actor_id uuid, target_institution_id uuid, connection_id uuid, ...` |
| `claim_mcp_mutation_idempotency` | `target_institution_id uuid, target_tool_id uuid, idempotency_key uuid` |

## RLS policies and grants

Existing RLS policies cover institution-scoped SELECT only:
- `audit_events_tenant_select`: uses `private.is_active_institution_member()`
- `mcp_connections_tenant_select`: uses `private.is_active_institution_member()`
- `mcp_tools_tenant_select`: uses `private.is_active_institution_member()`
- `skills_tenant_select`: uses `private.is_active_institution_member()`

No platform-scoped RLS policies exist yet for any table.

## Skill package Storage bucket and policies

- `skill-packages` bucket exists and is private (non-public)
- No Storage policies for `skill-packages` bucket exist yet — no upload/download/delete policies

## Audit event shape

- `audit_events` has: `id`, `institution_id` (nullable), `actor_id`, `action`, `object_type`, `object_id`, `result`, `metadata` (jsonb), `created_at`

## Security and performance advisors

Two WARN-level findings (neither in scope):
1. `authenticated_security_definer_function_executable` — `public.accept_invitation` is SECURITY DEFINER callable by authenticated
2. `auth_leaked_password_protection` — leaked password protection disabled

No findings related to the scoped tables or functions.

## Drift decision

**Drift exists.** Local and linked migration histories diverge with 11 remote-only and 8 local-only migrations. Until the drift is reconciled (either by pulling remote-only migrations into local, or pushing local-only migrations to remote), a new migration cannot be safely applied. A reconciliation commit must land first.

**Current local-only migrations that touch scope-related objects:**
- `20260727010000_single_global_agent_flat_skills.sql` — creates `skill_owner_scope` type and adds `owner_scope` to `skills`

This migration is already present on both local and remote (matched), so the scope infrastructure on the `skills` table is already deployed. The remaining scope work (MCP ownership, qualified names, scope-aware RPCs, Storage policies, RLS) requires the reconciliation to be completed first.
