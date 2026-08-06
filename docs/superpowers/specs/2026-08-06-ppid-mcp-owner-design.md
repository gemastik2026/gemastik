# PPID MCP Owner Repair

Date: 2026-08-06

## Problem

The PPID bootstrap accepts an arbitrary institution slug. The documented and
Compose defaults currently use `pemkab-bojonegoro`, so the `PPID Adapter`
connection is created with the Pemkab institution as its immutable owner even
though the endpoint and tools belong to PPID.

## Decision

Use `ppid` as the canonical institution slug for the PPID MCP integration.

The application change has three parts:

1. The PPID bootstrap and `syncPpidAdapterConnection` reject a management
   context whose institution slug is not `ppid`.
2. Compose defaults, the root bootstrap examples, and affected tests use
   `ppid` so new deployments cannot silently recreate the wrong ownership.
3. A forward-only Supabase migration repairs existing data that matches the
   canonical `PPID Adapter` name under `pemkab-bojonegoro`.

The migration preserves connection IDs, tool IDs, credentials, endpoint,
discovery revision, and health state. It updates the owner-bearing columns on
the connection and its MCP policy/idempotency children, and changes active
tool namespaces from `pemkab-bojonegoro/<tool>` to `ppid/<tool>`. Historical
audit rows remain unchanged; one new reassignment event records the repair.

## Migration safety

The migration is conditional and idempotent in effect:

- If no misowned `PPID Adapter` exists, it does nothing.
- If the `ppid` institution is missing while a misowned connection exists, it
  fails rather than guessing an owner.
- If a `PPID Adapter` already exists under `ppid`, or if a target qualified
  name/policy key would collide, it fails before mutating data.
- It temporarily removes the existing owner-immutability trigger inside the
  migration transaction, updates the rows, and recreates the trigger before
  completion.
- It does not move agents, Skills, Knowledge, or unrelated MCP connections;
  those resources retain their existing ownership.

## Data flow after the change

```text
bootstrap <source-path>
  -> institution slug must be `ppid`
  -> create_mcp_connection resolves the verified PPID management owner
  -> mcp_connections.institution_id = PPID institution
  -> discovery writes `ppid/<tool>` qualified names
  -> runtime resolves PPID-owned tools and active PPID policy rows
```

## Tests and acceptance criteria

- Unit coverage rejects Pemkab as a PPID bootstrap owner and accepts `ppid`.
- Bootstrap caller tests assert the canonical slug is passed into the sync
  service.
- A migration contract test checks the source/target selection, conflict
  guards, child-owner updates, namespace rewrite, and trigger restoration.
- Existing Platform and PPID MCP tests remain green.
- After migration, the Platform MCP list labels the connection `PPID`, the
  PPID workspace lists it, the Pemkab workspace does not, and runtime tool
  names use the `ppid/` namespace.

## Rollout

Apply the database migration before running the PPID bootstrap again. Then run
the bootstrap with the `ppid` institution slug, health/discovery checks, and
the focused unit/contract tests. No credential values or raw MCP payloads are
included in logs or test assertions.
