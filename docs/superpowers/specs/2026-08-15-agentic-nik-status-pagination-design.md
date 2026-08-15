# Agentic NIK Status Pagination Design

**Date:** 2026-08-15

## Context

Citizens can currently track PPID requests through `ppid.lookup_status`, whose
backend already accepts either a ticket number or a NIK. The live PPID tracking
Skill and the shared Gov-Agent instructions nevertheless guide the model toward
ticket-only lookup. Dukcapil and DPMPTSP status lookup currently requires a
ticket number plus a verification code, and their MCP tools return only one
application.

The desired experience is consistent across the PPID, Dukcapil, and DPMPTSP
agents: a citizen who has forgotten a ticket can provide a 16-digit NIK in the
ordinary chat, browse every matching application five at a time from newest to
oldest, and ask naturally for another page. The model—not a regex router or a
pagination state machine—decides when and how to call the status tool.

This design deliberately accepts the product decision that NIK is entered and
retained as an ordinary citizen chat message. The assistant must not repeat it,
and it remains excluded from tool output, logs, traces, and audit metadata.

## Goals

- Let all three institution agents look up status using exactly one of a ticket
  number or NIK.
- Let NIK lookup browse the complete matching history with page-based
  pagination, five items per page by default.
- Keep tool selection and page navigation agentic: no intent regex, forced
  status tool choice, or code path dedicated to phrases such as “berikutnya.”
- Remove verification codes completely from Dukcapil and DPMPTSP persistence,
  submit responses, integration APIs, MCP clients, and MCP tools.
- Return only a bounded public status projection and never return NIK.
- Produce repeatable browser evidence, including screenshots, with the
  `playwright-cli` skill.

## Non-goals

- Adding NIK to a service that does not already collect it.
- Making applications without a stored NIK discoverable through NIK lookup.
- Aggregating results from several institutions into one cross-institution tool
  call. Each institution-owned agent calls its own bound MCP status tool.
- Changing PPID's unrelated public portal lookup flow.
- Adding deterministic intent classification, pagination orchestration, or a
  hidden “next page” command handler.
- Preserving backward compatibility for Dukcapil or DPMPTSP clients that still
  send, store, or expect `verification_code`.

## Chosen Approach

Use indexed NIK columns in institution application tables and agent-driven
page-number pagination.

Cursor pagination would remain stable when new applications arrive, but the
current Gov-Agent session reloads only committed user and assistant messages;
it does not restore prior MCP tool results across citizen turns. Persisting tool
history or adding a cursor state machine would materially expand the runtime
and work against the requested agentic boundary. Page numbers are visible in
the assistant's ordinary conversation history, allowing the model to infer the
next page and choose the next tool call without special orchestration. The
accepted trade-off is that concurrent inserts can shift offset-based pages.

Direct queries against `payload_json` were rejected because they are difficult
to index consistently across SQLite and PostgreSQL and make long histories
increasingly expensive. A separate lookup-index table was rejected as
unnecessary synchronization overhead for the current domain.

## Architecture

### Persistence

PPID continues to use its existing NIK association and lookup implementation.

Dukcapil and DPMPTSP add a nullable, indexed `nik` column to their application
tables. New submissions copy a valid NIK from the validated payload into this
column when the selected service already defines a NIK field. The column remains
nullable because DPMPTSP services such as Rekomendasi Penelitian and Izin
Reklame do not collect NIK and are explicitly outside NIK lookup.

Each service receives a real Alembic migration rather than relying on
`SQLModel.create_all`, which cannot alter existing tables. The migration:

1. adds the nullable `nik` column;
2. reads existing `payload_json` rows in bounded batches;
3. copies only string values matching exactly 16 digits;
4. creates an index supporting NIK lookup;
5. removes the `verification_code` column.

The row-by-row JSON backfill keeps the migration portable between the SQLite
development/test environment and PostgreSQL deployments. Invalid or absent
legacy values remain `NULL` and are not discoverable through NIK.

### Status query behavior

Every institution status operation accepts one of two strict shapes:

```json
{ "ticket_number": "DKP-2026-0001" }
```

or:

```json
{ "nik": "3507010203040506", "page": 1, "page_size": 5 }
```

The variants are mutually exclusive and reject unknown fields. `page` defaults
to 1. `page_size` defaults to 5 and is limited to 1–10. Ticket lookup ignores
pagination by making pagination fields invalid in the ticket variant and
returns zero or one item. Its envelope always uses `page: 1`, `page_size: 1`,
and zero-or-one values for both `total_items` and `total_pages`.

NIK matching is exact. Results use a deterministic newest-first order:
`created_at DESC`, then `ticket_number DESC` as a tie-breaker. The database
computes the full match count, applies `(page - 1) * page_size` as the offset,
and returns the requested bounded slice. The accepted concurrent-insert
trade-off is documented: an item may shift between pages if a new matching
application arrives during browsing.

### Uniform page envelope

The PPID, Dukcapil, and DPMPTSP MCP tools return the same top-level page shape:

```json
{
  "items": [],
  "page": 1,
  "page_size": 5,
  "total_items": 0,
  "total_pages": 0
}
```

Every item contains enough safe data for a short chat list:

- `ticket_number`;
- an institution-appropriate service or record type;
- `status`;
- submission timestamp; and
- last-updated timestamp when available.

Existing safe institution-specific status details may remain when they are
already part of the public projection, but payload fields, documents, complete
identity, NIK, and verification credentials are forbidden. PPID's status result
is wrapped in the page envelope rather than returned as a bare array.

For NIK lookup, `total_items` counts all matching records and `total_pages` is
`ceil(total_items / page_size)`. A request beyond the last page succeeds with an
empty `items` list and the actual totals. A lookup with no matches uses the same
empty page response so it does not create a distinct “known NIK” error channel.

### Verification-code removal

Dukcapil and DPMPTSP stop generating verification codes during submission.
Their application models, migrations, Pydantic schemas, integration endpoints,
MCP TypeScript interfaces, MCP Zod schemas, fixtures, tests, and active service
documentation remove the field. Historical design records remain immutable.
Successful and idempotent duplicate submissions return only the submission
status and authoritative ticket number.

The cutover is intentionally not backward compatible. Discovery and contract
tests must fail if a stale status tool still requires `verification_code` or a
submission response still exposes it.

## Agent Behavior

### Agent-owned decision making

The current status-specific deterministic route is removed from the platform:

- delete the status intent regex and `shouldForceStatusLookup` path;
- stop passing a `forceStatusLookup` flag through the turn runner;
- do not set status-tool `toolChoice` from citizen text; and
- do not add a handler for “next,” “previous,” page numbers, or equivalent
  natural-language phrases.

The model continues to receive the institution-scoped tool catalog, explicit
Skill bindings, strict tool schemas, and status-use guidance. These are
capabilities and instructions, not forced routing. The model chooses whether a
turn is a status request, which identifier variant to use, and which page to
request.

The existing deterministic validation and authorization boundaries remain:
JSON-schema/Zod/Pydantic validation, MCP tool allow-lists, institution ownership,
rate limiting, safe projections, and error sanitization are not delegated to
the model.

### Conversation flow

1. A citizen asks to check an application status.
2. If no identifier is available, the agent offers ticket number or NIK.
3. If the citizen has forgotten the ticket, the agent asks for a 16-digit NIK.
4. When a NIK is provided, the agent calls the bound institution status tool
   with `page: 1` and the default `page_size: 5`.
5. The agent renders every returned item as a concise list containing ticket,
   service, status, submitted date, and updated date. It never repeats the NIK.
6. The agent states “Halaman X dari Y” and, when another page exists, naturally
   offers to show more history.
7. If the citizen asks for the next page, the model reads the NIK and prior page
   number from the ordinary conversation history and decides to call the tool
   with the incremented page. No platform code interprets the phrase.
8. If the relevant NIK has fallen outside the session history available to the
   model, the agent asks the citizen to provide it again rather than guessing.

A direct valid-NIK status request can skip the identifier question. A ticket
request uses the ticket variant and renders its zero-or-one result through the
same page envelope.

### Skill and prompt changes

The PPID tracking Skill changes from ticket-only fields and prose to an optional
ticket/NIK choice described in natural language. Its flow reference explains
page-based NIK history.

Dukcapil and DPMPTSP bootstrap instructions and generated Skill references
replace “ticket and verification code” with “ticket or NIK.” They make clear
that NIK lookup is available only when that service submission stored NIK.

Shared Gov-Agent instructions describe status tools as ticket-or-NIK tools,
explain the page fields and output, prohibit assistant NIK echo, and require
answers to be grounded in actual tool results. They do not contain keyword
matching or force a tool at the platform level.

## Validation, Privacy, and Failure Handling

- NIK must match `^[0-9]{16}$` exactly.
- Ticket numbers are trimmed and normalized according to the owning
  institution's existing rules.
- Sending both ticket and NIK, neither identifier, pagination with a ticket, a
  page below 1, or a page size outside 1–10 fails validation.
- Invalid NIK format produces a repairable validation response; the agent asks
  the citizen to correct it without claiming that no application exists.
- A valid lookup with no matches returns an empty page and a generic citizen
  message.
- A page beyond the end returns an empty page with accurate totals; the agent
  explains that the history has ended.
- MCP/API unavailability remains distinguishable from an empty lookup. The
  agent reports temporary unavailability and never concludes that an
  application does not exist.
- Institution integration status endpoints retain credential authentication
  and rate limiting. Rate-limit keys and logs do not contain the lookup value.
- NIK never appears in MCP output, assistant messages, audit records, traces,
  telemetry, or application logs.
- By explicit product choice, the citizen's own ordinary chat message may
  contain NIK and follows the existing conversation retention and deletion
  lifecycle. No new secondary transcript, pagination state, or tool-input
  persistence is introduced.
- Removing verification codes means anyone who knows a ticket or NIK can obtain
  the bounded public status projection. The projection therefore excludes raw
  payloads, documents, full applicant identity, contact details, and private
  administrative data.

## Testing Strategy

### Unit and contract tests

- Migration tests cover valid backfill, invalid/absent NIK, index creation, and
  complete verification-code removal on both supported database dialects used
  by the repository.
- Domain/API tests cover ticket lookup, NIK lookup, more than ten historical
  matches, newest-first ordering, stable tie-breaking, page defaults, custom
  page size, maximum page size, a page beyond the end, invalid NIK, mutually
  exclusive input shapes, and DPMPTSP records without NIK.
- Submission tests prove that new and duplicate responses no longer create,
  persist, or return a verification code.
- MCP server/client/manifest tests prove all three status tools expose the
  agreed input union and page envelope and never return NIK.
- PPID regression tests cover both information-request and objection ticket
  lookup while NIK history continues to include only records associated with
  the NIK by the existing PPID policy.
- Platform prompt and factory tests prove that the status regex, forced tool
  choice, and status routing flag no longer exist. A scripted/fake model test
  chooses NIK page 1 and later page 2 from conversation context, demonstrating
  model-owned selection without asserting keyword routing.
- Sanitization tests reject NIK in tool output, audit, trace, and log material.

### Cross-plane integration

For PPID, Dukcapil, and a NIK-bearing DPMPTSP service, integration tests:

1. submit several synthetic applications under one NIK;
2. capture their authoritative ticket numbers;
3. look up one application by ticket;
4. browse all results by NIK across enough pages to exhaust the history;
5. assert no duplicate or missing fixtures in a stable data set; and
6. assert every response satisfies the page contract and omits NIK and
   verification-code fields.

### Browser evidence with `playwright-cli`

Browser acceptance uses the explicitly requested `playwright-cli` skill, not
only component tests. Fixtures use synthetic 16-digit NIK values and at least
six matching applications per institution so page 2 is real.

For each of PPID, Dukcapil, and a NIK-bearing DPMPTSP service, the browser run:

1. opens the real Gov-Agent UI;
2. asks to check status after forgetting the ticket;
3. submits the synthetic NIK in ordinary chat;
4. waits for the five-item first-page response;
5. captures a snapshot and screenshot;
6. asks naturally for the next history page;
7. waits for the model-selected page-2 tool result;
8. captures a second snapshot and screenshot;
9. inspects console output and relevant network/tool evidence; and
10. closes the browser session cleanly.

The minimum evidence set is six screenshots: page 1 and page 2 for each of the
three institutions. Evidence also records the actual MCP calls with `page: 1`
and `page: 2`, so screenshots are not treated as proof of backend execution by
themselves. The acceptance report is stored under `docs/superpowers/evidence/`
and links each scenario to its screenshots, assertions, tool-call evidence, and
browser-console result. Screenshot files also live under a dated directory in
`docs/superpowers/evidence/`; they contain only synthetic citizen data.

## Acceptance Criteria

1. Every institution status tool accepts exactly one of ticket number or NIK.
2. NIK lookup returns the full matching history through pages of five items by
   default and at most ten items per request.
3. Results are newest-first with deterministic ticket tie-breaking.
4. The model chooses status tools and pages without status regex routing,
   forced tool choice, or special pagination handlers.
5. PPID and Dukcapil NIK history works for records with stored NIK; DPMPTSP NIK
   history works only for records whose service already stored NIK.
6. Ticket lookup continues to return zero or one matching public status.
7. Verification codes no longer exist in active Dukcapil/DPMPTSP persistence,
   schemas, responses, clients, fixtures, tests, or service documentation;
   historical design records are not rewritten.
8. NIK is absent from tool output, assistant messages, logs, traces, and audit
   metadata; its presence in the citizen's ordinary chat message is the only
   accepted transcript exposure.
9. MCP unavailability is never presented as “not found.”
10. Cross-plane tests pass for all three institutions.
11. `playwright-cli` evidence includes six readable screenshots and actual
    page-1/page-2 MCP call evidence with no browser-console errors.

## Rollout

1. Apply the Dukcapil and DPMPTSP schema migrations before deploying their new
   API images.
2. Deploy institution APIs and MCP servers together because the contract cutover
   is not backward compatible.
3. Rediscover the changed MCP tool schemas and republish the updated institution
   Skills/bootstrap output.
4. Deploy the Platform agent prompt/factory changes after all institution MCP
   endpoints expose the new contract.
5. Run cross-plane tests and the `playwright-cli` evidence journey against the
   integrated environment.
6. Roll back the application release if contract discovery or verification
   fails. Database rollback must follow the explicit migration downgrade and
   is not performed automatically by the application.
