# Aggregate Supabase Runtime Repair

## Goal

Make the aggregate development stack connect PPID to the existing
`Gemastik 2026` Supabase project and remove the missing Gov-Agent key warnings
without exposing credentials or weakening production security.

## Current State

- The aggregate `.env` points the platform client at project
  `mugmiizchsoknjxvbjxk`.
- The PPID Postgres host, user, and password were placeholders.
- The Supabase project is healthy but does not yet contain the PPID Alembic
  schema or the least-privileged `ppid_app` role.
- `GOV_AGENT_VAULT_KEY` and `GOV_AGENT_COOKIE_HASH_KEY` are absent.
- The Docker host should use the IPv4 Supavisor session pooler rather than the
  IPv6-only direct database endpoint.

## Design

Use `aws-0-ap-northeast-1.pooler.supabase.com:5432` with the owner username
`postgres.mugmiizchsoknjxvbjxk` only for schema migration and role
provisioning. Run the repository's existing Alembic migrations through the
one-shot PPID container. The migrations create the PPID tables, RLS policies,
grants, and a `NOLOGIN` `ppid_app` role.

Generate a separate random password for `ppid_app`, provision that role with
the existing repository script, and switch the running PPID API to
`ppid_app.mugmiizchsoknjxvbjxk`. Store secrets only in the ignored aggregate
`.env`. Generate both Gov-Agent keys as independent random 32-byte values
encoded as base64.

The owner database password must not remain as the PPID runtime password.
`DATABASE_MIGRATION_URL` may retain the owner connection only in the ignored
local `.env` for future migrations; it must never be passed to the normal PPID
API service.

## Error Handling

- Stop before migration if the owner connection cannot execute `select 1`.
- Do not retry authentication failures; report that the Supabase database
  password is incorrect.
- Do not switch the runtime user until Alembic reaches its head revision and
  `ppid_app` can log in.
- Preserve all generated secrets if a later verification step fails so that
  retries do not invalidate encrypted Gov-Agent data.

## Verification

1. Verify the owner session-pooler connection with `select 1`.
2. Run `alembic upgrade head` and confirm the head revision remotely.
3. Provision `ppid_app` and verify a runtime `select 1`.
4. Recreate `ppid-api` and `platform-web`.
5. Confirm there are no database-resolution or missing-key warnings.
6. Confirm PPID can query its tables and all aggregate HTTP health endpoints
   return 200.
7. Run the Compose verification suite and relevant PPID configuration tests.

