# Agentic NIK Status Pagination Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Let PPID, Dukcapil, and NIK-bearing DPMPTSP agents look up status by one ticket or NIK, browse all matching NIK history in model-selected pages, remove verification codes from Dukcapil/DPMPTSP, and capture Playwright CLI evidence.

**Architecture:** Add indexed nullable NIK columns to Dukcapil and DPMPTSP, page-based status envelopes to all three MCP tools, and strict API validation. Remove only the platform status regex/forced route so the model chooses tools and page numbers from the conversation.

**Tech Stack:** FastAPI, SQLModel, Alembic, TypeScript, Zod, MCP SDK, Next.js, OpenAI Agents SDK, Vitest, pytest, Playwright CLI.

## Global constraints

- Input is exactly one of the ticket variant or the NIK/page variant; both, neither, and unknown fields are invalid.
- NIK lookup is exact, newest-first, page 1 by default, five items by default, maximum ten per page.
- Ticket lookup returns zero or one item with page 1 and page size 1 metadata.
- NIK never appears in tool output, assistant text, audit, trace, telemetry, or logs. The ordinary user message may contain it by explicit product choice.
- DPMPTSP rows without stored NIK remain ticket-only.
- Verification codes disappear from active Dukcapil/DPMPTSP persistence, APIs, MCP clients/servers, schemas, fixtures, tests, and service docs.
- The model chooses status tools and pages. No status regex route, forced status tool choice, or next-page handler is allowed.
- Use synthetic NIK values only. Browser evidence uses playwright-cli, six screenshots, actual tool calls, and zero console errors.

## File map

- PPID API: systems/ppid/api/app/api/integration.py, systems/ppid/api/app/services/information_requests.py, and systems/ppid/api/tests.
- PPID MCP: systems/ppid/mcp-server/src/ppid, its contracts/fixtures, and MCP tests.
- Dukcapil API: systems/dukcapil/api/app/{models,schemas,main}.py, Alembic versions, and API tests.
- DPMPTSP API: systems/dpmptsp/api/app/{models,schemas,main}.py, Alembic versions, and API tests.
- Institution MCP: systems/dukcapil/mcp-server/src/institution and systems/dpmptsp/mcp-server/src/institution.
- Platform: systems/platform/web/lib/gov-agent, bootstrap scripts, integration contracts, and unit/integration/E2E tests.
- Evidence: docs/superpowers/evidence/2026-08-15-agentic-nik-status-pagination/.

---

### Task 1: Define the page contract and PPID MCP boundary

**Files:** Modify PPID integration contracts, PPID MCP client/server/projection, reference fixture contracts/tools, and their existing unit tests.

**Produces:** A strict ticket-or-NIK/page input union and StatusPage with items, page, page_size, total_items, and total_pages.

- [ ] Write failing schema tests for valid ticket, valid NIK, NIK page 2, missing identifier, both identifiers, ticket plus page, invalid NIK, and page size 11. Reject NIK and verification_code in safe items.
- [ ] Run focused tests:
~~~bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/ppid-contracts.test.ts
npm test --workspace @gemastik/ppid-mcp-server -- --run tests/ppid/server.test.ts
~~~
Expected: failure because the current schema is not paginated.
- [ ] Implement the strict union, defaults, bounds, page output, PPID MCP forwarding, and reference fixture envelope.
- [ ] Re-run the focused tests and all PPID adapter contract tests.
- [ ] Commit with:
~~~bash
git add systems/platform/web/lib/integrations/ppid systems/ppid/mcp-server systems/platform/web/tests/unit/ppid-contracts.test.ts
git commit -m "feat: define paginated PPID status contract"
~~~

### Task 2: Implement PPID API pages

**Files:** Modify systems/ppid/api/app/api/integration.py, services/information_requests.py, test_integration_api.py, test_information_request_service.py, and real-PPID MCP integration tests.

**Produces:** POST information-requests/lookup returns a page envelope; public portal lookup remains unchanged.

- [ ] Add failing tests that create six records under a synthetic NIK and assert page 1 has five, page 2 has one, total_items is six, total_pages is two, order is newest-first, output omits NIK, empty pages are generic, and both identifiers are rejected.
~~~python
page = lookup({"nik": "9999999999999999", "page": 1, "page_size": 5})
assert len(page["items"]) == 5
assert page["total_items"] == 6
assert page["total_pages"] == 2
~~~
- [ ] Run the PPID API test files and verify failure.
- [ ] Add page fields to the integration request; for NIK count exact matches, order by created time and a stable tie-breaker, offset/limit, and project safe items. Keep ticket information-request and objection branches with fixed page 1/page size 1.
- [ ] Update PPID MCP client parsing and run all PPID API and real adapter tests.
- [ ] Commit:
~~~bash
git add systems/ppid/api systems/ppid/mcp-server/tests/integration/real-ppid-api.test.ts
git commit -m "feat: paginate PPID status history by NIK"
~~~

### Task 3: Dukcapil persistence, API, migration, and tests

**Files:** Modify systems/dukcapil/api/app/models.py, schemas.py, main.py, API tests, and admin boundary tests. Create Alembic revision 0003_nik_status_lookup.

**Produces:** Nullable indexed Application.nik, no verification_code field, and ticket-or-NIK page lookup.

- [ ] Add failing tests requiring submit responses to contain only status and ticket_number; create six synthetic NIK records; test ticket lookup, NIK page 1/page 2, newest-first order, invalid/both/missing identifiers, empty/out-of-range pages, and no NIK or verification code in output.
- [ ] Run focused Dukcapil API tests and verify failure on the old code contract.
- [ ] Add nullable indexed nik. Migration adds the column, backfills valid 16-digit payload values in bounded batches, creates the index, and drops verification_code. Downgrade recreates only the nullable column.
- [ ] Remove code generation/storage/response; extract a valid payload NIK; implement strict input, count/offset/limit, safe projection, and fixed ticket page metadata.
- [ ] Run all Dukcapil API tests and commit:
~~~bash
pytest -q systems/dukcapil/api/tests
git add systems/dukcapil/api
git commit -m "feat: add Dukcapil NIK status pagination"
~~~

### Task 4: DPMPTSP persistence, API, migration, and tests

**Files:** Modify systems/dpmptsp/api/app/models.py, schemas.py, main.py, API tests, and admin boundary tests. Create Alembic revision 0003_nik_status_lookup.

**Produces:** Nullable indexed Application.nik and the same page contract; rows from services without NIK remain ticket-only.

- [ ] Add failing health-worker tests with six synthetic NIK records, plus research/advertisement tests proving ticket lookup still works and NIK lookup excludes rows with NULL NIK.
- [ ] Run focused DPMPTSP tests and verify failure on verification_code.
- [ ] Add the portable nullable-NIK migration and remove verification_code generation, persistence, response, and input requirement.
- [ ] Implement exact ticket/NIK page queries, totals, ordering, generic empty pages, and safe status projection.
- [ ] Run all DPMPTSP API tests and commit:
~~~bash
pytest -q systems/dpmptsp/api/tests
git add systems/dpmptsp/api
git commit -m "feat: add DPMPTSP NIK status pagination"
~~~

### Task 5: Update institution MCP adapters

**Files:** Modify both institution MCP client.ts/server.ts, tests, and contract manifests.

**Produces:** InstitutionSubmission with only status/ticket_number and InstitutionStatusPage status lookup accepting ticket or NIK/page.

- [ ] Add failing tests for tool schema discovery, ticket forwarding, NIK page 2 forwarding, both-identifier rejection, page output, and absence of verification_code.
- [ ] Run both MCP test suites and verify failure.
- [ ] Replace status schemas/types, descriptions, forwarding types, submission types, fixtures, and contract metadata. Do not add a new tool name.
- [ ] Run both MCP suites and commit:
~~~bash
npm test --workspace @gemastik/dukcapil-mcp-server
npm test --workspace @gemastik/dpmptsp-mcp-server
git add systems/dukcapil/mcp-server systems/dpmptsp/mcp-server systems/dukcapil/contracts/contract.json systems/dpmptsp/contracts/contract.json
git commit -m "feat: expose ticket-or-NIK paginated status tools"
~~~

### Task 6: Make Platform status behavior agentic

**Files:** Modify systems/platform/web/lib/gov-agent/agent-factory.ts, turn-runner.ts, agent-instructions.ts, bootstrap-ppid-mvp.ts, bootstrap-institution-mvp.ts, and their unit tests.

**Produces:** Status tool selection stays auto; prompt and generated Skills teach ticket/NIK pages without regex routing.

- [ ] Add failing tests that remove shouldForceStatusLookup expectations, require toolChoice auto, assert ticket-or-NIK/page/no-echo guidance, and script model calls for NIK page 1 then page 2 from conversation context.
- [ ] Run focused agent-factory, turn-runner, agent-instructions, and bootstrap tests and verify failure.
- [ ] Delete STATUS_LOOKUP_REQUEST_PATTERN, shouldForceStatusLookup, routeToStatus, forceStatusLookup, and forced status toolChoice. Leave knowledge routing and mutation gates intact.
- [ ] Update prompt/bootstrap prose with 16-digit NIK, default page 1/page size 5, max 10, newest-first, page totals, natural next-page model choice, no NIK echo, and no verification-code wording.
- [ ] Run focused tests and platform typecheck; commit:
~~~bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-agent-instructions.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/unit/bootstrap-institution-mvp.test.ts
npm run typecheck --workspace @gemastik/platform-web
git add systems/platform/web/lib/gov-agent systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/scripts/bootstrap-institution-mvp.ts systems/platform/web/tests/unit
git commit -m "feat: make NIK status pagination agentic"
~~~

### Task 7: Cross-plane and Playwright CLI evidence

**Files:** Modify multi-institution integration tests; create or modify the NIK status E2E test; create evidence README, snapshots, tool-call JSON, and six PNGs under the dated evidence directory.

**Produces:** Six matching synthetic applications per institution (DPMPTSP health-worker only), page 1/page 2 tool evidence, and screenshots.

- [ ] Add failing integration assertions for all three status tools: page 1 five items, page 2 remainder, newest-first, no NIK, no verification_code.
- [ ] Run the focused integration test and verify failure.
- [ ] Add fixture setup with stable synthetic NIK/idempotency data. Fixture code may capture tool calls but must not translate “next” into page numbers.
- [ ] Read the playwright-cli references for test execution, sessions, tracing, and screenshots. Start the integrated stack and use live snapshot refs:
~~~bash
playwright-cli open http://localhost:3000
playwright-cli snapshot --filename=ppid-before.yaml
playwright-cli fill "getByRole('textbox', { name: 'Pesan' })" "Saya lupa nomor tiket, cek status dengan NIK 3201234500000001"
playwright-cli press Enter
playwright-cli snapshot --filename=ppid-page-1.yaml
playwright-cli screenshot --filename=docs/superpowers/evidence/2026-08-15-agentic-nik-status-pagination/ppid-page-1.png
playwright-cli fill "getByRole('textbox', { name: 'Pesan' })" "Tampilkan riwayat berikutnya"
playwright-cli press Enter
playwright-cli snapshot --filename=ppid-page-2.yaml
playwright-cli screenshot --filename=docs/superpowers/evidence/2026-08-15-agentic-nik-status-pagination/ppid-page-2.png
playwright-cli console
playwright-cli requests
playwright-cli close
~~~
Repeat for Dukcapil and NIK-bearing DPMPTSP with distinct synthetic NIKs.
- [ ] Write README evidence mapping screenshots to actual page 1/page 2 tool arguments, visible item counts, totals, snapshots, and zero console errors.
- [ ] Run the E2E test, inspect all six PNGs with the image viewer, and commit:
~~~bash
npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/gov-agent-nik-status.spec.ts
git add systems/platform/web/tests/integration/multi-institution-agent.test.ts systems/platform/web/tests/e2e/gov-agent-nik-status.spec.ts docs/superpowers/evidence/2026-08-15-agentic-nik-status-pagination
git commit -m "test: capture agentic NIK status E2E evidence"
~~~

### Task 8: Active docs and final verification

**Files:** Modify docs/operations/ppid-integration.md, active PPID/Dukcapil/DPMPTSP README and contract docs; leave historical design docs immutable.

- [ ] Search for stale active verification-code wording:
~~~bash
rg -n -i "verification_code|kode verifikasi|ticket.*and.*code|tiket.*kode" systems/ppid systems/dukcapil systems/dpmptsp systems/platform/web contracts docs/operations
~~~
- [ ] Update active service/API/MCP docs to ticket-or-NIK pagination and records-without-NIK behavior.
- [ ] Run:
~~~bash
npm run lint
npm run typecheck
npm test
npm run test:ppid-cross-plane
npm run verify
~~~
Record exact environment blockers in the evidence README and do not claim blocked commands passed.
- [ ] Review diff, six PNGs, and status; commit final docs:
~~~bash
git diff --check
git status --short
git add docs/operations systems/ppid/README.md systems/dukcapil/README.md systems/dpmptsp/README.md
git commit -m "docs: record NIK status lookup operations"
~~~

## Self-review checklist

- Tasks 1–2 cover PPID page envelope, API pagination, ticket regressions, and safe output.
- Tasks 3–4 cover both migrations, code-free submissions, NIK backfill, and records without NIK.
- Task 5 covers both institution MCP adapters and active contracts.
- Task 6 removes deterministic status routing and updates live/bootstrap guidance.
- Task 7 covers model-selected page 1/page 2 plus six Playwright CLI screenshots and tool-call evidence.
- Task 8 covers active docs, full verification, and truthful blocker reporting.
- No task depends on an undefined function or field; later tasks consume the page envelope and input union produced earlier.
