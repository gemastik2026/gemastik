# Aggregate Supabase Runtime Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the aggregate PPID service to the existing Supabase project through a least-privileged runtime role and install valid local Gov-Agent keys.

**Architecture:** Use the IPv4 Supavisor session pooler with the Supabase owner only for connectivity checks, Alembic, and role provisioning. After the schema and grants exist, rotate the ignored aggregate `.env` to the `ppid_app` runtime role and independently generated Gov-Agent keys, recreate affected containers, and verify database-backed behavior.

**Tech Stack:** Docker Compose, Supabase Postgres 17, Supavisor session mode, Alembic, SQLAlchemy/psycopg 3, OpenSSL, Next.js, FastAPI

## Global Constraints

- Supabase project ref is `mugmiizchsoknjxvbjxk`.
- Session pooler is `aws-0-ap-northeast-1.pooler.supabase.com:5432`.
- The owner role is used only for schema migration and role provisioning.
- The normal PPID API runs as `ppid_app.mugmiizchsoknjxvbjxk`.
- Secrets remain only in the ignored root `.env` and must never be printed.
- Existing Gov-Agent keys, once valid, must never be rotated automatically.
- Stop immediately on authentication, migration, or runtime-role verification failure.

---

### Task 1: Verify Owner Connectivity

**Files:**
- Read: `.env`
- Read: `compose.yml`
- Read: `compose.dev.yml`
- Read: `systems/ppid/api/app/core/config.py`

**Interfaces:**
- Consumes: The owner database password already stored in `.env`.
- Produces: A verified owner connection to the correct Supabase database.

- [ ] **Step 1: Confirm the supplied password is present without printing it**

Run:

```bash
node - <<'NODE'
const fs = require("node:fs");
const env = Object.fromEntries(
  fs.readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);
const password = env.POSTGRES_PASSWORD ?? "";
if (password.length < 8 || /replace|your-|example|changeme/i.test(password)) {
  throw new Error("Supabase owner password is not ready");
}
console.log("Supabase owner password is present");
NODE
```

Expected: `Supabase owner password is present`, with no secret value in output.

- [ ] **Step 2: Reproduce the current PPID database failure**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env \
  logs --no-color --tail=120 ppid-api
```

Expected: existing log contains `Name or service not known` from the old database host.

- [ ] **Step 3: Test the owner connection through the session pooler**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env run --rm \
  -e POSTGRES_HOST=aws-0-ap-northeast-1.pooler.supabase.com \
  -e POSTGRES_PORT=5432 \
  -e POSTGRES_DB=postgres \
  -e POSTGRES_USER=postgres.mugmiizchsoknjxvbjxk \
  -e DATABASE_SSLMODE=require \
  ppid-api python -c \
  'from sqlalchemy import text; from app.db.database import engine; c=engine.connect(); print(c.execute(text("select current_database(), current_user")).one()); c.close()'
```

Expected: exit code 0 and database `postgres` with the owner user. The password must not appear.

---

### Task 2: Install the PPID Schema and Provision the Runtime Role

**Files:**
- Read: `systems/ppid/api/alembic/versions/20260720_01_conventional_ppid_baseline.py`
- Read: `systems/ppid/api/alembic/versions/20260721_02_supabase_hardening.py`
- Read: `systems/ppid/api/alembic/versions/20260722_03_service_focused_portal.py`
- Read: `systems/ppid/api/alembic/versions/20260723_04_ppid_integration_idempotency.py`
- Read: `systems/ppid/api/scripts/provision_supabase_role.py`

**Interfaces:**
- Consumes: The verified owner connection from Task 1.
- Produces: Alembic head schema and a login-enabled `ppid_app` role with a new random password held only in memory until Task 3.

- [ ] **Step 1: Run all Alembic migrations as the owner**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env run --rm \
  -e POSTGRES_HOST=aws-0-ap-northeast-1.pooler.supabase.com \
  -e POSTGRES_PORT=5432 \
  -e POSTGRES_DB=postgres \
  -e POSTGRES_USER=postgres.mugmiizchsoknjxvbjxk \
  -e DATABASE_SSLMODE=require \
  ppid-api alembic upgrade head
```

Expected: exit code 0 and upgrades through revision `20260723_04`.

- [ ] **Step 2: Confirm the remote migration revision**

Run a read-only Supabase SQL query:

```sql
select version_num
from public.alembic_version;
```

Expected: exactly one row with `20260723_04`.

- [ ] **Step 3: Generate the runtime password without printing it**

Use one orchestration cell to run `openssl rand -base64 36`, retain the trimmed
result in memory as `runtimePassword`, and assert its length is at least 32.
Do not emit the command output.

- [ ] **Step 4: Provision `ppid_app` with the in-memory password**

Run the one-shot PPID container with the same owner overrides as Step 1 and
pass `runtimePassword` only through `PPID_APP_DATABASE_PASSWORD`. Execute:

```python
from app.core.config import settings
settings.DATABASE_MIGRATION_URL = settings.database_connection_url()
from scripts.provision_supabase_role import provision
provision()
```

Expected: `Role database ppid_app siap digunakan oleh FastAPI.`

- [ ] **Step 5: Verify the runtime login before changing `.env`**

Run a one-shot PPID container with:

```text
POSTGRES_HOST=aws-0-ap-northeast-1.pooler.supabase.com
POSTGRES_PORT=5432
POSTGRES_DB=postgres
POSTGRES_USER=ppid_app.mugmiizchsoknjxvbjxk
DATABASE_SSLMODE=require
```

Pass the in-memory `runtimePassword` value as the container's
`POSTGRES_PASSWORD` environment variable without emitting it.

Execute:

```python
from sqlalchemy import text
from app.db.database import engine
with engine.connect() as connection:
    print(connection.execute(text("select current_user")).scalar_one())
    print(connection.execute(text("select count(*) from public.users")).scalar_one())
```

Expected: exit code 0, current user `ppid_app`, and a numeric user count.

---

### Task 3: Install Local Secrets and Restart the Aggregate Stack

**Files:**
- Modify: `.env`

**Interfaces:**
- Consumes: The verified `runtimePassword` retained by Task 2.
- Produces: Runtime-only PPID credentials, two valid Gov-Agent keys, and recreated aggregate services.

- [ ] **Step 1: Generate missing Gov-Agent keys**

Read `.env` without emitting it. For each of `GOV_AGENT_VAULT_KEY` and
`GOV_AGENT_COOKIE_HASH_KEY`:

- preserve the existing value when it decodes to exactly 32 bytes;
- otherwise generate `openssl rand -base64 32`;
- assert the two resulting values differ.

- [ ] **Step 2: Update `.env` atomically through `apply_patch`**

Set these exact non-secret fields:

```dotenv
POSTGRES_HOST=aws-0-ap-northeast-1.pooler.supabase.com
POSTGRES_PORT=5432
POSTGRES_DB=postgres
POSTGRES_USER=ppid_app.mugmiizchsoknjxvbjxk
DATABASE_SSLMODE=require
```

Replace `POSTGRES_PASSWORD` with `runtimePassword`, add the two validated
Gov-Agent keys, and do not add `DATABASE_MIGRATION_URL`. Build the patch in
memory and pass it directly to `apply_patch`; do not print the patch or secret
values.

- [ ] **Step 3: Validate secret shapes without printing values**

Run a local validator that reports only:

```text
POSTGRES_PASSWORD: present=true
GOV_AGENT_VAULT_KEY: decoded_bytes=32
GOV_AGENT_COOKIE_HASH_KEY: decoded_bytes=32
keys_are_distinct=true
```

Expected: all four conditions are true.

- [ ] **Step 4: Recreate the affected services**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d \
  --force-recreate ppid-api platform-web
```

Expected: both containers start and `ppid-api` becomes healthy.

- [ ] **Step 5: Verify startup logs**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env \
  logs --no-color --since=3m ppid-api platform-web
```

Expected:

- no `Name or service not known`;
- no `GOV_AGENT_VAULT_KEY variable is not set`;
- no `GOV_AGENT_COOKIE_HASH_KEY variable is not set`;
- no authentication or permission errors.

---

### Task 4: Verify Database Behavior and Repository Checks

**Files:**
- Test: `systems/ppid/api/tests/test_config.py`
- Test: `scripts/verify-compose.sh`

**Interfaces:**
- Consumes: The migrated database and recreated services from Task 3.
- Produces: Evidence that configuration, database access, Compose, and HTTP endpoints work.

- [ ] **Step 1: Verify the runtime database from the live API container**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec -T \
  ppid-api python -c \
  'from sqlalchemy import text; from app.db.database import engine; c=engine.connect(); print(c.execute(text("select current_user, count(*) from public.users group by current_user")).one()); c.close()'
```

Expected: user `ppid_app` and a numeric count.

- [ ] **Step 2: Run PPID configuration tests**

Run:

```bash
systems/ppid/api/scripts/test.sh tests/test_config.py
```

Expected: all selected tests pass.

- [ ] **Step 3: Run Compose verification**

Run:

```bash
npm run verify:compose
```

Expected: exit code 0 and no missing Gov-Agent key warnings.

- [ ] **Step 4: Verify aggregate endpoints**

Run:

```bash
for url in \
  http://127.0.0.1:3000/ \
  http://127.0.0.1:3000/api/health \
  http://127.0.0.1:3100/healthz \
  http://127.0.0.1:8000/api/health \
  http://127.0.0.1:5173/
do
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "$url")"
  test "$code" = 200
  printf '%s %s\n' "$code" "$url"
done
```

Expected: all five URLs return HTTP 200.

- [ ] **Step 5: Inspect final service status**

Run:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env ps
```

Expected: all four aggregate services are running; all services with health
checks are healthy.
