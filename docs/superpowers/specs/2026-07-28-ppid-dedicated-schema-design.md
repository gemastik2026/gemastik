# PPID Dedicated Schema in the Shared Supabase Project Design

**Date:** 2026-07-28
**Status:** Approved for implementation planning

## 1. Objective

Move every PPID database object out of the shared `public` schema of the
existing Supabase project (`mugmiizchsoknjxvbjxk`, region `ap-northeast-1`)
into a dedicated `ppid` schema inside the same `postgres` database, so that:

- PPID and Platform tables no longer mix in `public` (organizational clarity);
- the `ppid_app` runtime role holds privileges only inside the `ppid` schema
  (harder isolation than today's per-table GRANTs in `public`);
- PPID data can be lifted to another Supabase project or Postgres cluster
  later with a single `pg_dump --schema=ppid` (future migration readiness).

The Platform side is untouched: it keeps using the same Supabase project, the
same `public` schema, and the same Data API/Auth/Storage behavior.

## 2. Approved Decisions

- **One project, one database, two schemas.** Platform stays in `public`;
  PPID gets a dedicated `ppid` schema in the same `postgres` database. A true
  second database was considered and rejected (see §7).
- **Drop & recreate.** Because the shared database holds no important PPID
  data, the five existing Alembic revisions are rewritten in place to create
  every object in schema `ppid`, the legacy tables in `public` are dropped by
  a guarded one-shot reset script, and `alembic upgrade head` rebuilds the
  schema from zero. Migration history is deliberately rewritten; this is only
  acceptable because no live data exists yet.
- **Zero application code and zero environment changes.** Unqualified table
  names in the PPID API resolve to the `ppid` schema through
  `ALTER ROLE ppid_app SET search_path = ppid`. The connection string
  (host, database, user) is unchanged. SQLModel model classes stay as-is.
- **`alembic_version` moves too.** Alembic is configured with
  `version_table_schema="ppid"` so all PPID state, including migration
  bookkeeping, lives in the `ppid` schema and travels with future
  `pg_dump --schema=ppid`.
- **Security pattern parity.** Every hardening behavior that exists today
  (RLS enabled per table, `<table>_ppid_app_all` policies, least-privilege
  GRANTs to `ppid_app`, REVOKEs from `PUBLIC`/`anon`/`authenticated`/
  `service_role`, deny-all policy on `alembic_version`) is preserved verbatim
  and retargeted from `public` to `ppid`.
- **The `ppid_app` role is not dropped** by the reset; only tables are. The
  existing `provision_supabase_role.py` password flow keeps working.

## 3. Scope

### 3.1 In scope

- Rewrite of the five Alembic revisions under
  `systems/ppid/api/alembic/versions/` so every table, index, policy, grant,
  revoke, and default-privilege statement targets schema `ppid`:
  - `20260720_01_conventional_ppid_baseline.py` — add
    `CREATE SCHEMA IF NOT EXISTS ppid`; create `users`,
    `public_information`, `permohonan_informasi`, `berkas_dokumen` with
    `schema="ppid"`.
  - `20260721_02_supabase_hardening.py` — retarget RLS, policies, GRANTs,
    REVOKEs, and default privileges to `ppid`; add
    `ALTER ROLE ppid_app SET search_path = ppid`; grant `USAGE ON SCHEMA
    ppid` instead of `public`.
  - `20260722_03_service_focused_portal.py` — create `keberatan_informasi`
    and `berkas_keberatan` in `ppid`; drop `public_information` from `ppid`;
    retarget all grants/policies.
  - `20260723_04_ppid_integration_idempotency.py` — create
    `integration_idempotency` in `ppid`.
  - `20260727_05_integration_idempotency_hardening.py` — retarget hardening
    to `ppid`.
- `systems/ppid/api/alembic/env.py`: set `version_table_schema="ppid"` for
  both offline and online migration contexts.
- New guarded reset script `systems/ppid/api/scripts/reset_ppid_schema.py`:
  - connects as the owner through `DATABASE_MIGRATION_URL`;
  - refuses to run unless `PPID_SCHEMA_RESET_CONFIRMED=true` (same guard
    pattern as `PPID_MVP_FIXTURE_CONFIRMED`);
  - drops only the explicitly named legacy PPID objects in `public`
    (`users`, `public_information`, `permohonan_informasi`, `berkas_dokumen`,
    `keberatan_informasi`, `berkas_keberatan`, `integration_idempotency`,
    and `alembic_version`), each with `IF EXISTS`; never issues a blanket
    `DROP SCHEMA public`, because Platform tables live there.
- One-shot execution through the existing `compose.migrate.yml` pattern:
  reset script first, then `alembic upgrade head`.
- New isolation test proving the security boundary (see §6).
- Documentation updates: root `README.md` (Security Boundary, Migration
  Ownership) and `systems/ppid/README.md`.

### 3.2 Out of scope

- Platform Supabase migrations (`systems/platform/web/supabase/migrations/`)
  and Platform application behavior.
- A true second database in the same cluster, the IPv4 add-on, and any
  direct-connection topology (rejected alternative, §7).
- Data migration: the shared database holds no important PPID data, so no
  `pg_dump`/restore path is built.
- `ppid-mcp-server`, `ppid-web`, contracts, and the Integration API — none
  of them reference the database schema.
- Changes to `DATABASE_MIGRATION_URL`, `POSTGRES_*`, or any other secret
  values.

## 4. Current State (verified)

- Single hosted Supabase project `mugmiizchsoknjxvbjxk`; no local Supabase
  stack. Development and production both point at this project through the
  Supavisor session pooler (`aws-0-ap-northeast-1.pooler.supabase.com:5432`,
  IPv4). The development machine has no IPv6 route.
- PPID tables at Alembic head, all in schema `public`: `users`,
  `permohonan_informasi`, `berkas_dokumen`, `keberatan_informasi`,
  `berkas_keberatan`, `integration_idempotency`, plus `alembic_version`.
  (`public_information` was dropped by revision `20260722_03` and only
  reappears if that revision is downgraded.)
- Role `ppid_app` is created `NOLOGIN` by revision `20260721_02`;
  `scripts/provision_supabase_role.py` grants `LOGIN` and sets the password.
  Today it holds per-table GRANTs in `public` — the thin boundary this design
  removes.
- Alembic connects as the owner via `DATABASE_MIGRATION_URL`
  (`settings.database_connection_url(migration=True)`); the runtime connects
  as `ppid_app` via `POSTGRES_*`.
- The PPID application code contains no explicit `public.` schema
  references, so `search_path` resolution requires no code changes.
- Integration between Platform and PPID is HTTP/MCP only; nothing joins
  across the two systems' tables.

## 5. Design

### 5.1 Architecture

```text
Supabase project mugmiizchsoknjxvbjxk ── database postgres
├── schema public ── Platform tables (Supabase migrations, Data API visible)
└── schema ppid ──── PPID tables + alembic_version (never exposed by PostgREST)
     └── ppid_app: search_path=ppid, GRANTs inside ppid only, zero GRANTs in public
```

PostgREST on Supabase exposes only configured API schemas (`public` by
default), so a dedicated `ppid` schema is invisible to the Data API by
construction. The retained RLS policies and REVOKEs are defense in depth on
top of that.

### 5.2 Security model after the change

- `ppid_app` receives `USAGE ON SCHEMA ppid` and the existing per-table
  least-privilege GRANTs inside `ppid` (unchanged privilege matrix).
- `ppid_app` receives no GRANT on any `public` object. Schema-level `USAGE`
  on `public` still arrives implicitly through the `PUBLIC` pseudo-role and
  cannot be revoked for one role without breaking Platform; it confers no
  table access, so any `public.<platform_table>` query from `ppid_app` fails
  with permission denied. The isolation test in §6 proves this.
- `search_path = ppid` means unqualified runtime queries never resolve into
  `public` even accidentally.
- The rewritten hardening revision keeps the portable `DO $...$` guards so
  REVOKEs of Supabase API roles only execute when those roles exist.
- `ALTER DEFAULT PRIVILEGES IN SCHEMA ppid ... REVOKE ... FROM
  anon/authenticated/service_role` mirrors today's `public`-schema default
  revocations, so future tables in `ppid` never gain accidental Data API
  privileges.

### 5.3 Execution flow

1. Rewrite the five revisions and `env.py` (§3.1).
2. Run the guarded reset script once against the shared project
   (`PPID_SCHEMA_RESET_CONFIRMED=true`, owner via `DATABASE_MIGRATION_URL`).
3. Run the existing migration one-shot:
   `docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml
   --env-file systems/ppid/.env run ppid-api alembic upgrade head`.
4. Recreate the PPID stack (`ppid-api`, then `ppid-mcp-server`, `ppid-web`)
   and confirm `/api/health` and `/readyz`.
5. Re-run the PPID test suite, contract tests, isolation test, and
   `npm run verify`.

Because development and production share the one hosted project, the reset
runs exactly once; both environments use the rebuilt `ppid` schema. The
first admin is re-seeded from `FIRST_ADMIN_USERNAME`/`FIRST_ADMIN_PASSWORD`
on the fresh schema.

### 5.4 Error handling and rollback

- Each Alembic revision runs inside a Postgres transaction; a failed
  revision rolls back cleanly and can be re-run after the fix.
- The reset script is idempotent (`DROP ... IF EXISTS`, explicit object
  names) and aborts early when the confirmation flag is missing, when the
  owner URL is absent, or when any unexpected PPID-shaped object would be
  dropped.
- Full rollback = `git revert` the migration rewrite, then reset + upgrade
  again; tables land back in `public`. There is no inter-revision downgrade
  path after the rewrite — the accepted trade-off of the approved
  drop-and-recreate approach.
- If `alembic upgrade head` fails partway, the schema may contain a prefix
  of the revisions; re-running the command resumes from `ppid.alembic_version`.

## 6. Testing and Verification

- Existing PPID API pytest suite passes against the rebuilt `ppid` schema.
- Contract tests for `ppid-integration-v1` and `ppid-mcp-v2` stay green
  (the reset wipes stored idempotency keys, which is acceptable pre-launch).
- New isolation test (runs as `ppid_app`):
  - a SELECT/INSERT round-trip on `ppid.users` succeeds, matching its GRANT
    matrix (`users` is SELECT/INSERT only for `ppid_app`);
  - `information_schema.role_table_grants` filtered to grantee `ppid_app`
    and schema `public` returns an empty set, i.e. no legacy GRANT survives;
  - `to_regclass('public.<name>')` is null and `to_regclass('ppid.<name>')`
    is not null for every PPID table name (`users`, `permohonan_informasi`,
    `berkas_dokumen`, `keberatan_informasi`, `berkas_keberatan`,
    `integration_idempotency`, `alembic_version`).
- `npm run verify` passes at the end.

## 7. Alternatives Considered

- **True second database in the same Supabase cluster.** Hardest possible
  isolation and simplest future migration. Rejected: the hosted Supavisor
  pooler only serves the primary `postgres` database, the direct endpoint is
  IPv6-only, the development machine has no IPv6 route, and the IPv4 add-on
  adds recurring cost. The user explicitly chose schema separation instead.
- **In-place `ALTER TABLE ... SET SCHEMA ppid` migration.** Preserves test
  data and keeps append-only history. Rejected by the user in favor of
  rewriting history for a clean baseline, which is safe only because no
  important data exists.
- **Explicit `schema="ppid"` in every SQLModel model.** Most explicit, but
  touches many application files and still needs the same migration rewrite.
  `search_path` achieves identical runtime behavior with zero code churn.

## 8. Documentation Updates

- Root `README.md`: Security Boundary and Migration Ownership sections state
  that PPID objects live in the dedicated `ppid` schema and that `ppid_app`
  holds no privileges in `public`.
- `systems/ppid/README.md`: reset + rebuild procedure, the
  `PPID_SCHEMA_RESET_CONFIRMED` guard, and the rule that every future
  hand-written migration must qualify objects with `schema="ppid"`.
