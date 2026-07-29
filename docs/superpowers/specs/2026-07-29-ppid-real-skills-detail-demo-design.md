# PPID Real Skills and Detail Chat Preview Design

## Goal

Publish three production PPID skills—Permohonan Informasi Publik, Pelacakan Status Permohonan, and Pengajuan Keberatan—against the configured PPID MCP Adapter, and show a safe chat-flow preview in each skill's detail page.

## Scope

- The bootstrap script is the provisioning boundary. It requires a healthy `PPID Adapter` connection with the seven tools discovered from the real `/mcp` endpoint; no tool IDs, schemas, or connection health are fabricated in the UI.
- It creates or updates exactly the three named institution-owned skills, attaches their fields to the real global agent, then publishes them.
- Packages include `SKILL.md`, `references/alur-layanan.md`, and `references/data-dan-tool.md`. The references identify the exact PPID MCP operations and the confirmation rule for writes.
- The regular Skill Collection and Skill Studio remain the source of truth. The PPID-specific local demo collection is removed from the route.
- The detail page identifies the three PPID skills by their canonical package name and exposes a `Demo percakapan` tab. It renders static, clearly labelled preview turns patterned after the landing-page modal. It never invokes MCP, sends an idempotency key, or creates a real application.

## Real MCP Mapping

| Skill | Read operation | Write operation |
| --- | --- | --- |
| Permohonan Informasi Publik | `ppid.validate_information_request` | `ppid.create_information_request` |
| Pelacakan Status Permohonan | `ppid.lookup_status`, `ppid.reconcile_information_request` | none |
| Pengajuan Keberatan | `ppid.lookup_status` | `ppid.create_objection` |

The running Gov Agent uses the live MCP connection from `mcp_connections` and its discovered tools. Its existing gate requires consent, review, and confirmation before write operations; the skills guide the agent to use that gate rather than bypass it.

## UI

`PpidSkillConversationPreview` renders user/assistant bubbles, a PPID tool receipt, and the final registration/status result. The copy and information hierarchy follow the landing modal. The preview begins with a “Pratinjau alur—tidak mengirim data” notice so the visual proof cannot be mistaken for a real request.

The generic `SkillStudio` accepts an optional preview key. Existing non-PPID skills retain Editor/Evaluasi behavior unchanged; the three canonical PPID skills add the preview tab between Editor and Evaluasi.

## Validation

- Unit-test the bootstrap result for exactly three skills, the canonical MCP tool references, and the required write-field sets.
- Component-test that each preview is available in the studio and that it labels itself as a non-mutating preview while exposing the expected PPID tool name.
- Run focused Vitest suites, TypeScript checking, and linting.
- Run the bootstrap only with configured Supabase plus a healthy real PPID Adapter; verify its postcondition from `loadLiveGovAgent`.
