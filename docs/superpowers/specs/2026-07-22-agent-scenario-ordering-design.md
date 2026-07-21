# Agent Scenario Ordering Persistence Design

## Status: Approved

## Problem

The current `agent_test_scenarios` table has no `sort_order` column. Scenario ordering is determined by insertion order (`created_at, id`), which cannot be reordered by operators. The agent builder needs explicit user-controllable sort order for scenarios.

## Decision

Add a `sort_order` column to `agent_test_scenarios` using the same pattern as `skills` and `skill_fields`.

## Database Changes

- New column: `sort_order integer` (nullable during backfill, then `NOT NULL DEFAULT 0`)
- Backfill: `ROW_NUMBER() OVER (PARTITION BY institution_id, agent_id ORDER BY created_at, id)`
- Constraint: `CHECK (sort_order BETWEEN 0 AND 10000)`
- Index: `(institution_id, agent_id, sort_order, id)` for efficient ordered queries

## RPC Compatibility

The existing `save_agent_draft` function is updated in a separate migration to accept `sortOrder` from the draft JSON's scenario objects. The loop over `jsonb_array_elements(draft -> 'scenarios')` inserts `(scenario_draft ->> 'sortOrder')::integer`.

## Snapshot Compatibility

- `AgentVersionSnapshotV1`: legacy snapshot without sortOrder — normalized to V3 via `sortOrder: index + 1`
- `AgentVersionSnapshotV2`: legacy snapshot without sortOrder — normalized to V3 via `sortOrder: index + 1`
- `AgentVersionSnapshotV3`: current snapshot with `sortOrder` in `TestScenarioDraft`

## Sandbox Draft/Active Ordering

Draft scenarios ordered by `sort_order ASC, id ASC`. Active version scenarios from snapshot V3 use `sortOrder ASC, id ASC`. Legacy V1/V2 scenarios get `sortOrder: index + 1` through normalization.

## Rollback Compatibility

- Rolling back the migration drops the `sort_order` column and the function change
- Existing V3 snapshots with `sortOrder` in their JSON are unaffected by column removal
- New publications after rollback will not persist sort order

## Deployment Order

1. Migration: add column, backfill, set NOT NULL, add constraint/index
2. Update RPC function
3. Deploy application code with V3 snapshot type
4. Regenerate database types

## Why UI-Only Ordering Cannot Satisfy Persistence

- Scenario order must survive page refresh, agent reload, and publication
- Version comparison shows ordered scenario lists — order must be part of the immutable snapshot
- Draft save uses the same atomic RPC that writes full draft state; order must be part of the draft contract
