# Design Spec: Remove MCP Tool-to-Skill Mapping in MCP Integration

**Date:** 2026-07-25  
**Status:** Approved  
**Scope:** `systems/platform/web`

---

## 1. Executive Summary

This design removes the tool-to-skill mapping layer (`skill_mcp_tools`) from the MCP (Model Context Protocol) integration in the platform. Previously, users had to explicitly map discovered MCP tools to specific skills via a web UI form. In the updated design:
- Skills declaratively define tool usage within their `SKILL.md` instructions and configs.
- Active MCP tools (`is_active = true`) belonging to healthy MCP connections of an institution are automatically exposed to agents and evaluation runners at runtime.
- The MCP Connection detail UI (`/workspace/[institutionSlug]/mcp/[connectionId]`) is simplified to manage connection health, credentials, tool discovery, and tool testing without any mapping forms.

---

## 2. Goals & Non-Goals

### Goals
1. **Database Clean-up:**
   - Drop table `public.skill_mcp_tools` and function `public.replace_mcp_tool_mappings`.
   - Update DB functions (`update_mcp_connection`, `save_agent_draft`, publication transactions) to remove `skill_mcp_tools` dependencies.
   - Remove unused indexes and RLS policies associated with `skill_mcp_tools`.
2. **UI Simplification:**
   - Remove `ToolMappingForm` (`components/mcp/tool-mapping-form.tsx`) and Server Action `updateToolMappings`.
   - Clean up MCP connection detail page (`/workspace/[institutionSlug]/mcp/[connectionId]/page.tsx`).
3. **Runtime Exposure:**
   - Update evaluation runner (`/api/internal/skill-evaluations/[sessionId]/turns/route.ts` & `mcp-bridge.ts`) to fetch all active MCP tools under active institution connections.
4. **Codebase & Test Maintenance:**
   - Update Supabase database types (`lib/supabase/database.types.ts`).
   - Fix unit and integration tests affected by the removal of `skill_mcp_tools`.

### Non-Goals
- Altering the MCP connection discovery protocol or credentials encryption.
- Changing non-MCP skill mechanisms.

---

## 3. Detailed Architecture & Design

### 3.1 Database Migration (`supabase/migrations/20260725224000_remove_skill_mcp_tools.sql`)
- Drop table `public.skill_mcp_tools` with `CASCADE`.
- Drop function `public.replace_mcp_tool_mappings` with `CASCADE`.
- Replace or update functions referencing `skill_mcp_tools`:
  - `update_mcp_connection` / `update_mcp_connection_v2`: Remove deletes on `skill_mcp_tools`.
  - `save_agent_draft`: Remove insert logic for `skill_mcp_tools`.
  - `publish_agent_revision`: Remove joins/selects on `skill_mcp_tools`.

### 3.2 Web UI (`systems/platform/web`)
- Delete `components/mcp/tool-mapping-form.tsx`.
- Modify `app/(management)/workspace/[institutionSlug]/mcp/[connectionId]/page.tsx`:
  - Render connection overview, status badge, credentials edit form, and `ToolTable`.
  - Omit `ToolMappingForm`.
- Remove `updateToolMappings` from `app/(management)/workspace/[institutionSlug]/mcp/actions.ts`.

### 3.3 Service Layer & API (`lib/mcp/service.ts`, `lib/skill-evaluations/mcp-bridge.ts`)
- Remove `replaceMcpToolMappings` function and `ToolMappingInput` interface.
- Update `getMcpConnectionDetail` query to exclude mapping data.
- Update evaluation turns endpoint `/api/internal/skill-evaluations/[sessionId]/turns/route.ts`:
  - Retrieve active tools directly via `select * from mcp_tools join mcp_connections on connection_id = mcp_connections.id where mcp_connections.institution_id = target_institution and mcp_tools.is_active = true`.

---

## 4. Verification Plan

1. **Database Migration Verification:**
   - Verify migration applies cleanly without SQL syntax or dependency errors.
2. **Typecheck & Build:**
   - Run `npx tsc --noEmit` and `npm run build` in `systems/platform/web`.
3. **Unit & Integration Testing:**
   - Run existing unit test suite (`npm run test` or `vitest`) and update tests referencing `replace_mcp_tool_mappings`.
