# Remove Management Sandbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the management workspace Sandbox and its scenario-driven Agent testing contract end to end, including the active database objects and environment configuration, while preserving unrelated Creator-shell, evaluator, iframe, and CSP sandbox isolation.

**Architecture:** Keep the existing Agent, Skill, Knowledge, MCP, Audit, and live-agent lifecycle surfaces intact. Remove the management Sandbox route/runtime and make Agent drafts, editor payloads, workspace overview, and live-agent RPCs scenario-free. Add one latest Supabase migration that redefines still-used Agent RPCs without scenario arguments, removes the obsolete publication RPC, then drops the historical Sandbox tables and enum types in FK-safe order. Historical migrations remain unchanged.

**Tech Stack:** Next.js/React, TypeScript, Vitest, Playwright, Supabase/Postgres migrations, generated Supabase database types, npm workspaces.

## Global Constraints

- Work only in `/home/faishal/gemastik/.worktrees/remove-management-sandbox` on branch `remove-management-sandbox`.
- Follow red-green verification for retained behavior: update/add focused tests first, run them to observe the expected failure, then change production code and rerun them.
- Do not rewrite historical migrations or historical superpowers documents.
- Do not remove generic `sandbox` references that implement Creator shell/evaluator isolation, iframe sandboxing, or CSP sandbox directives.
- Use `apply_patch` for source edits and file deletion. Keep commits small and descriptive.

## Task 1: Establish failing contracts for the removed surface

- [ ] Update the AdminShell and Agent editor component tests to assert that workspace navigation and editor sections no longer expose Sandbox/Skenario.
- [ ] Update Agent schema, draft-operation, optimistic-lock, save-draft integration, and editor fixtures to use the scenario-free AgentDraft contract; remove tests that only exercise deleted scenario operations.
- [ ] Update workspace overview tests to expect three prerequisites and no scenario/Sandbox blocker or query.
- [ ] Add migration source-contract assertions for the new clean-cut migration and update active `save_live_agent_config` signature expectations to omit `jsonb` scenarios.
- [ ] Run the focused component/unit/migration tests and record the expected failures before implementation.
- [ ] Commit the red test-contract changes as `test: define scenario-free management contracts`.

## Task 2: Remove application routes, UI, runtime, and Agent scenario plumbing

- [ ] Remove the Sandbox workspace nav item, icon import, breadcrumb label, route page/action, Sandbox UI components, Sandbox runtime modules, and their feature-only tests.
- [ ] Remove `ScenariosSection` from the Agent editor and remove scenario fields/types/schemas/operations from the Agent model.
- [ ] Remove scenario reads/writes from Agent service, management save action, skills repository RPC payload, and bootstrap script/result fixtures.
- [ ] Simplify workspace overview and delete scenario readiness code so only Agent/Skill, Knowledge, and MCP prerequisites remain.
- [ ] Run the focused component/unit/service/overview tests and the relevant TypeScript test compilation; fix only regressions caused by the removal.
- [ ] Commit the application changes as `refactor: remove management sandbox runtime`.

## Task 3: Cut the active database contract cleanly

- [ ] Add a migration after `20260805150000` that drops/recreates both active `save_live_agent_config` overloads without scenario parameters and preserves authorization, locking, audit, and return behavior.
- [ ] Redefine `save_agent_draft` without scenario deletion/insertion while preserving all active skill, knowledge-scope, package-cleanup, audit, and optimistic-lock behavior.
- [ ] Drop the unused legacy `publish_agent_revision` RPC whose body references scenarios and Sandbox runs.
- [ ] Drop the cross-table FK, then `sandbox_runs`, `agent_test_scenarios`, `run_status`, and `run_target`; dropping the tables removes their policies, indexes, grants, and constraints.
- [ ] Update `database.types.ts` to match the active schema and RPC argument shape.
- [ ] Extend schema/migration contract tests to assert the clean-cut migration removes both tables/types and active scenario RPC arguments.
- [ ] Run migration source tests and the hosted Supabase migration contract when its environment is available.
- [ ] Commit the database changes as `feat: remove management sandbox schema contract`.

## Task 4: Remove active configuration and documentation references

- [ ] Remove `SANDBOX_MUTATION_KEY_BASE64` from active env examples and platform compose configuration.
- [ ] Remove the management Sandbox contract command from operations documentation and correct the Creator-shell documentation so it no longer claims a general management Sandbox remains.
- [ ] Update remaining active tests that mention the deleted management secret or Sandbox-specific lifecycle behavior; preserve tests for unrelated isolation boundaries.
- [ ] Run a targeted repository search and classify any remaining `sandbox` references; only unrelated isolation/security references and historical records may remain.
- [ ] Commit the cleanup as `docs: remove management sandbox configuration references`.

## Task 5: Full verification and handoff

- [ ] Run `git diff --check` and inspect the complete diff for scope drift.
- [ ] Run the full platform-web Vitest suite with the root dependency binaries on `PATH`.
- [ ] Run platform-web lint, typecheck, and build; run the relevant Playwright/e2e checks if their local prerequisites are available.
- [ ] Re-run focused searches for route, import, table, enum, RPC argument, env-key, and management-document references.
- [ ] Confirm the original checkout is unchanged, report branch/worktree path and commits, and summarize any non-fatal environment warnings separately from test results.

