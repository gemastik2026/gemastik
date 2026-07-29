# Workspace Agent Skill Scope Repair

**Date:** 2026-07-29  
**Status:** Approved design, pending implementation plan

## Objective

Restore the PPID workspace Skills detail page by ensuring its server-side
loader creates an institution scope with the non-empty workspace slug from the
route.

## Root Cause

`getAgentSkillCollection` builds an institution scope with an empty
`institutionSlug`. `institutionScope` deliberately validates that slug as a
non-empty string, so the loader throws Zod's `too_small` error before the
Skill collection query runs. The resulting error boundary exposes the raw
validation error to the administrator.

## Design

The agent detail route will pass its `institutionSlug` into
`getAgentSkillCollection`. The service will accept that slug explicitly and
use it when calling `institutionScope`.

This keeps the resource-scope invariant intact: services that operate in an
institution context always receive both its UUID and its route slug. No
database schema, Skill records, URL format, or permissions change.

## Validation

Add a regression test for the service/route boundary that uses a valid
institution slug and confirms the Skill collection loader completes rather
than throwing a Zod minimum-length validation error. Run the focused test,
TypeScript typecheck, and the relevant workspace page test suite.

## Out of Scope

- Accepting empty workspace slugs in `institutionScope`.
- Changing singleton-agent selection or Skill data.
- Altering the error-boundary UI beyond preventing this invalid input from
  reaching it.
