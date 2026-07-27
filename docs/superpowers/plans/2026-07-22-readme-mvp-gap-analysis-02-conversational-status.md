# Plan 02: Gov-Agent Conversational Status

**Deliverable:** Kalimat bebas sampai status PPID nyata dalam dialog, dengan NIK transient.

**AC cakupan:** AC-01, AC-02, AC-11–AC-13

**Gate:** G3 - Kalimat bebas merutekan ke PPID, memilih skill status, meminta satu identifier sensitif, dan menampilkan data PPID nyata tanpa persistence identifier.

## Tasks

### T02.1: Citizen Runtime - Server-only Port Bindings

Create `lib/citizen-runtime/` directory that implements `RuntimePorts` interface from `lib/runtime/ports.ts`:

- `lib/citizen-runtime/ports.ts` - Implementation of RuntimePorts
  - `loadPublishedAgent()` - load agent from Supabase (via agents service)
  - `generateModel()` - call Ollama via AI gateway for intent/skill routing
  - `retrieveScoped()` - RAG retrieval using knowledge service
  - `resolveAccessPolicy()` - delegate to runtime/access-policy
  - `callTool()` - call MCP tools via MCP gateway for PPID adapter
  - `readRuntimeStore()` / `writeRuntimeStore()` - Supabase runtime store
  - `requestConsent()` - create consent record in Supabase
  - `requestHandoff()` - trigger staff handoff flow

### T02.2: Gov-Agent Orchestrator - Free Text → Intent → PPID Agent

Create `lib/citizen-runtime/orchestrator.ts`:
- Receive free text from citizen
- Route through AI model for intent detection
- Map intent to agent/skill
- If PPID status skill: ask for ticket_number or NIK
- NIK is accepted transiently in-memory only
- Call PPID MCP adapter for status lookup
- Display result without persisting NIK

### T02.3: Gov-Agent Components - CitizenTurnResult Renderer

Create `components/gov-agent/` directory with:
- `components/gov-agent/dialog.tsx` - Refactored dialog using CitizenTurnResult
- `components/gov-agent/message.tsx` - Message renderer with citations
- `components/gov-agent/prompt.tsx` - Prompt renderer (field, consent, confirmation, review, clarification)
- `components/gov-agent/types.ts` - Component types

### T02.4: PPID Agent Configuration

Create agent configuration for PPID:
- Agent definition with PPID skills
- Skill: "status_permohonan" - lookup status tool
- Skill: "informasi_ppid" - PPID information (RAG)
- Configure in seed data or agent config

### T02.5: Tests

- Unit tests for citizen runtime port bindings
- Integration tests for PPID status lookup conversation flow
- Test NIK is never persisted (checked in runtime store, logs, DB)
- Test free text → PPID agent routing

## Constraints
- NIK diteruskan secara transient dan tidak disimpan dalam transcript, prompt tersimpan, runtime state, trace, audit, URL, atau error
- Gov-Agent tidak memiliki Case View terstruktur
- Hanya data dan dokumen yang diizinkan oleh allowlist adapter yang dapat disampaikan
- Mutation selalu memerlukan review, konfirmasi eksplisit
