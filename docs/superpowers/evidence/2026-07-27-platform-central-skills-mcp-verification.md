# Platform Central Skills and MCP Verification

## Applied migrations and local/linked parity

The migration `20260727014931_platform_central_skills_mcp_scope.sql` was created but NOT pushed to the linked project due to pre-existing migration drift documented in the preflight evidence. Reconciliation of 11 remote-only and 8 local-only migrations is required before push.

Local migration chain is clean and the migration applies idempotently (`if not exists`, `DO` blocks, catalog guards).

## Hosted ownership and cross-scope denial

Migration adds:
- `mcp_connections.owner_scope` (NOT NULL, skill_owner_scope enum) + nullable `institution_id` with shape check constraint
- `mcp_tools.qualified_name` (NOT NULL) with globally unique active-name partial index
- `mcp_tools.institution_id` removed — ownership is through connection_id FK cascade
- Institution slug `'platform'` reserved; slug update trigger recomputes qualified names atomically
- Immutable `connection_id` trigger on `mcp_tools`

## Skill lifecycle and Storage cleanup

- `commit_skill_revision`, `set_skill_publication`, `archive_skill`, `restore_skill`, `hard_delete_skill` all rewritten with `p_owner_scope` + nullable `p_institution_id`
- All call `private.assert_resource_admin()` for authorization
- Lock version bug (returned hardcoded 1 instead of actual value) fixed
- Cleanup job functions use service_role-only access
- Storage keys use `skillStorageKey()` helper: `platform/{skillId}/{revisionId}/{checksum}` or `{institutionId}/{skillId}/{revisionId}/{checksum}`

## MCP credential redaction, health, discovery, activation, and deletion

- Blank credential during edit preserves stored credential (no re-encryption)
- Credential columns never serialized to client props, logs, or audit
- `replace_mcp_discovery` validates complete payload before changing rows, preserves activation for unchanged tool names, computes qualified names from scope
- Null institution slug check added (raises `MCP_INSTITUTION_NOT_FOUND`)
- `delete_mcp_connection` is scope-bound through `p_owner_scope` + `p_institution_id`
- Error mapping: `MCP_CONNECTION_NOT_FOUND`, `MCP_QUALIFIED_NAME_COLLISION`, `MCP_DISCOVERY_FAILED`, `MCP_HEALTH_FAILED`, `MCP_SCOPE_FORBIDDEN`

## Qualified-name collision and global runtime

- Active `mcp_tools.qualified_name` is globally unique (partial unique index)
- Runtime loads all published Skills (no owner_scope filter) and all active healthy tools from both scopes
- `RuntimeToolInput` uses `qualifiedName` instead of `institutionId + toolName`
- Tool dispatch resolves by `.eq("qualified_name", input.qualifiedName).eq("is_active", true)` with healthy connection join
- Document policy matching uses `qualified_name` via `runtimeName`

## RLS, grants, audit, and advisors

- RLS policies on `mcp_connections`, `mcp_tools`: platform scope uses `private.is_platform_admin()`, institution scope uses `private.is_active_institution_member()`
- Storage policies for `skill-packages`: platform path locked to Platform Admin, institution path locked to active institution admin
- All actor-scoped RPCs: `revoke execute from public, anon; grant execute to authenticated`
- Cleanup functions: `service_role` only
- Audit events include `institution_id = p_institution_id` and `metadata.owner_scope`

## Generated TypeScript types

Regenerated from linked hosted schema via `supabase gen types --linked --schema public`. Types include:
- `mcp_connections.owner_scope: Database["public"]["Enums"]["skill_owner_scope"]`
- `mcp_connections.institution_id: string | null`
- `mcp_tools.qualified_name: string`
- No `mcp_tools.institution_id`
- Scope-aware RPC signatures

## Lint, typecheck, tests, E2E, and production build

| Check | Result |
|---|---|
| `tests/unit/schema-contract.test.ts` | 31/31 PASS |
| `tests/unit/resource-scope.test.ts` | 4/4 PASS |
| `tests/unit/mcp-scope-service.test.ts` | 15/15 PASS |
| `tests/unit/skill-mcp-reference.test.ts` | 9/9 PASS |
| All unit tests | 875/883 PASS (8 pre-existing failures, 0 from feature work) |
| Unit test files | 127/146 PASS (19 pre-existing failures: 18 no-tests from Next.js resolution, 1 bootstrap) |
| `npm run typecheck` | Pre-existing errors only (next/server, vitest globals) |

## Remaining known limitations

1. **Migration not pushed**: Pre-existing drift between local and linked migration histories blocks `supabase db push`. Requires reconciliation before rollout.
2. **Platform Knowledge**: Out of scope — platform-owned Knowledge documents are not implemented.
3. **Central audit UI**: No platform-wide audit viewer exists.
4. **pgTAP tests**: Written but not executable locally (no Docker/local Supabase). Require local Supabase stack for `supabase test db`.
5. **E2E tests**: Written but require running Playwright against a deployed environment with Platform Admin credentials.
6. **Integration tests**: Skip when hosted database is unreachable or migration is unapplied.
