# Institution Document Storage and Sticky Layout Implementation Plan

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended) to implement this plan task-by-task with checkpoints.

**Goal:** Persist document bytes delivered by Dukcapil/DPMPTSP MCP submissions and let authenticated admins download them while keeping both portal sidebars and topbars sticky.

**Architecture:** Extend the existing institution document contract with optional metadata-only fields for validation and required base64/checksum fields for submit. Each API decodes and verifies bytes, writes them atomically under its own configurable private storage root, stores only safe metadata/reference in documents_json, and serves files through an admin-session endpoint. The two existing React portals use a credentialed Blob download helper and CSS sticky positioning; mobile keeps the current drawer behavior.

**Tech Stack:** Python 3.12, FastAPI, SQLModel, SQLite, Node/TypeScript, MCP SDK, Zod, React, Vite, Vitest, Testing Library, Playwright.

## Global Constraints

- Keep Dukcapil and DPMPTSP API, MCP, storage, and UI implementations separate; do not introduce shared institution business logic.
- Preserve current 5 MiB/10 MiB service document limits and 12-document request limit.
- Never expose document bytes, storage keys, filesystem paths, bearer tokens, or integration credentials in public/status/MCP responses or logs.
- Use the existing HttpOnly admin session for every download; do not add browser-held officer or integration tokens.
- Follow red-green-refactor: each production behavior gets a failing test before its implementation.
- Do not overwrite unrelated untracked design files in the repository.

---

### Files and Responsibilities

- Create systems/dukcapil/api/app/documents.py and systems/dpmptsp/api/app/documents.py for base64/checksum validation, atomic file persistence, safe metadata projection, and cleanup.
- Modify each institution API config.py, schemas.py, and main.py for storage configuration, document input fields, integration persistence, detail projection, and GET /api/admin/applications/{ticket_number}/documents/{document_id}.
- Modify each institution MCP institution/server.ts, institution/client.ts, and core/http.ts for document schema, transport size, and API request size.
- Modify systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts to lock in the already-supported schema-driven base64 injection for institution document arrays.
- Modify each portal src/api.ts, src/App.tsx, and src/styles.css for authenticated download UI and sticky layout.
- Extend each API, MCP, and web test suite with the new behavior; do not weaken existing authentication, masking, idempotency, or public-boundary assertions.

---

### Task 1: Add failing Dukcapil storage and download tests

**Files:**
- Modify: systems/dukcapil/api/tests/conftest.py
- Modify: systems/dukcapil/api/tests/test_integration.py
- Modify: systems/dukcapil/api/tests/test_admin_api.py

**Interfaces:**
- The API fixture passes document_storage_dir=str(tmp_path / "documents") into create_app.
- New integration requests use data=base64.b64encode(raw).decode() and sha256=hashlib.sha256(raw).hexdigest() alongside existing document metadata.
- The download route is expected at /api/admin/applications/{ticket}/documents/{document_id}.

- [ ] Step 1: Add a temp storage root to the fixture.

Update the client fixture signature to accept tmp_path and pass the per-test directory to create_app; this keeps tests isolated from /data.

- [ ] Step 2: Write a failing persistence test.

Add a test that submits a valid birth certificate containing one small PDF payload, reads the admin detail response, asserts the document has a non-empty document_id but no data or storage_key, then asserts the corresponding file under the fixture storage directory has exactly the original bytes.

- [ ] Step 3: Write a failing checksum rejection test.

Add a test that sends valid base64 bytes with sha256="0" * 64, expects 422, and verifies no application is created by checking the authenticated dashboard summary remains zero.

- [ ] Step 4: Write failing download/auth/idempotency tests.

Add tests that:

~~~
response = client.get(f"/api/admin/applications/{ticket}/documents/{document_id}")
assert response.status_code == 200
assert response.content == raw
assert response.headers["content-type"] == "application/pdf"
~~~

Also assert an anonymous client receives 401, a different document ID receives 404, and repeating the same Idempotency-Key does not create an additional stored file.

- [ ] Step 5: Run the focused tests and verify the expected RED state.

Run:

~~~
pytest -q systems/dukcapil/api/tests/test_integration.py systems/dukcapil/api/tests/test_admin_api.py
~~~

Expected: the new persistence, checksum, and download assertions fail because the input schema, storage, document ID, and route do not exist yet; existing unrelated tests must remain collected.

### Task 2: Implement Dukcapil private document storage and download

**Files:**
- Create: systems/dukcapil/api/app/documents.py
- Modify: systems/dukcapil/api/app/config.py
- Modify: systems/dukcapil/api/app/schemas.py
- Modify: systems/dukcapil/api/app/main.py
- Modify: systems/dukcapil/compose.dev.yml
- Test: systems/dukcapil/api/tests/test_integration.py
- Test: systems/dukcapil/api/tests/test_admin_api.py

**Interfaces:**
- DocumentInput accepts optional data: str and sha256: str so validation can use metadata-only drafts.
- create_app(..., document_storage_dir: str | None = None) stores Path(document_storage_dir or settings.document_storage_dir) on app.state.document_storage_dir.
- persist_documents(root: Path, application_id: str, documents: list[DocumentInput]) -> list[dict[str, object]] returns sanitized metadata records and writes no user-controlled path.

- [ ] Step 1: Add the failing implementation contract test for helper behavior.

Before implementation, add a small unit test in systems/dukcapil/api/tests/test_integration.py or a new test_documents.py that calls the planned helper with one valid base64 document and asserts the returned record contains document_id, storage_key, and checksum while the file bytes match.

- [ ] Step 2: Run the helper test to confirm it fails.

Run:

~~~
pytest -q systems/dukcapil/api/tests/test_documents.py
~~~

Expected: import/function failure because app.documents is not present.

- [ ] Step 3: Implement strict decode and atomic write.

In documents.py:

~~~
MAX_DOCUMENT_BYTES = 10_485_760
BASE64_RE = re.compile(r"^[A-Za-z0-9+/]*={0,2}$")
SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
~~~

For each document, require data and sha256 together when either is present, decode with base64.b64decode(..., validate=True), compare decoded length with size_bytes, compare SHA-256 with hmac.compare_digest, create a UUID document ID, write to <root>/<application_id>/<document_id> via a temporary file and os.replace, and return metadata excluding base64. Delete all files created during a failed batch. Metadata-only legacy entries remain without a document ID.

- [ ] Step 4: Wire storage into _create_application.

Use the existing service validation first. For a new idempotency key, persist documents, put the returned metadata in documents_json, commit the application/event transaction, and clean newly created files if the transaction fails. For an existing matching idempotency key, return duplicate before decoding or writing anything.

- [ ] Step 5: Add config, schema, detail projection, and protected download route.

Add DUKCAPIL_DOCUMENT_STORAGE_DIR defaulting to /data/documents, set /app/documents in the development compose service, and add optional Pydantic fields with strict extra-field rejection. _safe_application(..., detail=True) returns only document_id, field_key, filename, mime_type, and size_bytes. The download route authenticates with get_current_admin, finds the application and exact document_id, resolves the stored path under the configured root, and returns FileResponse(filename=..., media_type=...) without exposing the storage key.

- [ ] Step 6: Run the focused tests and refactor only after GREEN.

Run:

~~~
pytest -q systems/dukcapil/api/tests/test_documents.py systems/dukcapil/api/tests/test_integration.py systems/dukcapil/api/tests/test_admin_api.py
~~~

Expected: all focused Dukcapil API tests pass with the new bytes and download assertions.

- [ ] Step 7: Commit the Dukcapil API slice.

~~~
git add systems/dukcapil/api systems/dukcapil/compose.dev.yml
git commit -m "feat: persist Dukcapil application documents"
~~~

### Task 3: Add and implement DPMPTSP private document storage and download

**Files:**
- Create: systems/dpmptsp/api/app/documents.py
- Modify: systems/dpmptsp/api/app/config.py
- Modify: systems/dpmptsp/api/app/schemas.py
- Modify: systems/dpmptsp/api/app/main.py
- Modify: systems/dpmptsp/compose.dev.yml
- Test: systems/dpmptsp/api/tests/conftest.py
- Test: systems/dpmptsp/api/tests/test_integration.py
- Test: systems/dpmptsp/api/tests/test_admin_api.py

**Interfaces:**
- Mirror the Dukcapil API slice with DPMPTSP-specific settings prefix and service payloads; keep the module implementation local to DPMPTSP.
- Use the same endpoint shape and response metadata so both portals can use the same UI behavior without sharing backend code.

- [ ] Step 1: Add temp storage to the DPMPTSP fixture and write RED tests.

Add a valid research-clearance file with base64/checksum, assert persisted bytes and document_id, assert checksum mismatch returns 422, assert authenticated download returns exact bytes, anonymous/mismatched document requests are rejected, and duplicate idempotency does not write a second object.

- [ ] Step 2: Run the DPMPTSP focused tests and confirm RED.

~~~
pytest -q systems/dpmptsp/api/tests/test_integration.py systems/dpmptsp/api/tests/test_admin_api.py
~~~

- [ ] Step 3: Implement the local DPMPTSP document helper and API wiring.

Use the same strict base64/checksum/size checks, atomic UUID path, cleanup behavior, metadata projection, storage config (DPMPTSP_DOCUMENT_STORAGE_DIR), and protected download route described in Task 2, with DPMPTSP app imports and table data only.

- [ ] Step 4: Run both focused DPMPTSP helper/API tests and refactor after GREEN.

~~~
pytest -q systems/dpmptsp/api/tests/test_documents.py systems/dpmptsp/api/tests/test_integration.py systems/dpmptsp/api/tests/test_admin_api.py
~~~

- [ ] Step 5: Commit the DPMPTSP API slice.

~~~
git add systems/dpmptsp/api systems/dpmptsp/compose.dev.yml
git commit -m "feat: persist DPMPTSP application documents"
~~~

### Task 4: Extend both institution MCP contracts for file bytes

**Files:**
- Modify: systems/dukcapil/mcp-server/src/institution/server.ts
- Modify: systems/dukcapil/mcp-server/src/institution/client.ts
- Modify: systems/dukcapil/mcp-server/src/core/http.ts
- Modify: systems/dpmptsp/mcp-server/src/institution/server.ts
- Modify: systems/dpmptsp/mcp-server/src/institution/client.ts
- Modify: systems/dpmptsp/mcp-server/src/core/http.ts
- Test: systems/dukcapil/mcp-server/tests/server.test.ts
- Test: systems/dpmptsp/mcp-server/tests/server.test.ts

**Interfaces:**
- InstitutionDocument gains optional data?: string and sha256?: string.
- Validator schema accepts metadata-only entries; submit schema requires data and a 64-hex sha256 for every submitted document.
- MCP client and HTTP JSON body limit become 24 * 1024 * 1024, matching the existing PPID transport allowance for base64-expanded files.

- [ ] Step 1: Write RED MCP contract tests.

Change the successful submit calls to include a tiny base64 payload and matching checksum, and add an assertion that calling the validator with metadata-only documents still reaches the mock client. Add a schema-level assertion that a submit without document data is an MCP error and never calls client.submit.

- [ ] Step 2: Run both MCP suites and confirm RED.

~~~
npm run test --workspace @gemastik/dukcapil-mcp-server -- tests/server.test.ts
npm run test --workspace @gemastik/dpmptsp-mcp-server -- tests/server.test.ts
~~~

Expected: the new submit payload/schema assertions fail before schema and transport changes.

- [ ] Step 3: Implement the Zod document schemas and types.

Use a base metadata schema with optional data/sha256, then a submission schema with both required. Keep filename path rejection, MIME/size limits, and max 12 documents. Use a strict base64 regex and 64-character hexadecimal checksum regex; do not log rejected bytes.

- [ ] Step 4: Increase MCP request limits and forward the bytes unchanged.

Set both Express JSON parsers to json({ limit: "24mb" }) and both institution clients’ MAX_BODY_BYTES to 24 * 1024 * 1024. Keep the existing timeout, idempotency header, response cap, and error mapping. The client sends the JSON body it received after schema validation, including data and sha256.

- [ ] Step 5: Run MCP tests GREEN and typecheck both packages.

~~~
npm run test --workspace @gemastik/dukcapil-mcp-server
npm run test --workspace @gemastik/dpmptsp-mcp-server
npm run typecheck --workspace @gemastik/dukcapil-mcp-server
npm run typecheck --workspace @gemastik/dpmptsp-mcp-server
~~~

- [ ] Step 6: Commit the MCP contract slice.

~~~
git add systems/dukcapil/mcp-server systems/dpmptsp/mcp-server
git commit -m "feat: carry institution document bytes through MCP"
~~~

### Task 5: Lock in Platform attachment injection for institution schemas

**Files:**
- Modify: systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts

**Interfaces:**
- No production Platform change is expected: encodeDocumentArrayEntry already detects data/sha256 in the discovered MCP schema and emits base64/checksum.

- [ ] Step 1: Update the institution live schema fixture with data and sha256.

Add those properties to the document-array item schema, then update the existing institution dispatch expectation to assert data: "AQI=" for bytes [1, 2] and sha256 equal to the fixture checksum. Keep the separate validation-argument assertion metadata-only.

- [ ] Step 2: Run the focused Platform test and record the baseline behavior.

~~~
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-mutation-dispatch.test.ts
~~~

The production dispatcher already supports schema-driven base64 encoding, so this test may pass as soon as the fixture exposes data and sha256. If it fails, fix only the dispatcher/schema mismatch; keep the passing assertion as the regression test for the new MCP schema.

- [ ] Step 3: Run the focused Platform test GREEN and commit.

~~~
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-mutation-dispatch.test.ts
git add systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts
git commit -m "test: cover institution attachment byte dispatch"
~~~

### Task 6: Add credentialed download helpers and document actions to both portals

**Files:**
- Modify: systems/dukcapil/web/src/api.ts
- Modify: systems/dukcapil/web/src/App.tsx
- Modify: systems/dukcapil/web/src/styles.css
- Modify: systems/dpmptsp/web/src/api.ts
- Modify: systems/dpmptsp/web/src/App.tsx
- Modify: systems/dpmptsp/web/src/styles.css
- Test: systems/dukcapil/web/tests/api.test.tsx
- Test: systems/dukcapil/web/tests/app.test.tsx
- Test: systems/dpmptsp/web/tests/api.test.tsx
- Test: systems/dpmptsp/web/tests/app.test.tsx

**Interfaces:**
- ApplicationDetail.documents adds optional document_id.
- Each API exports downloadApplicationDocument(ticketNumber: string, documentId: string, filename: string): Promise<void>.
- The helper calls GET /api/admin/applications/{ticket}/documents/{documentId} with credentials: "include", converts the response to a Blob, clicks a temporary anchor, and revokes the object URL.

- [ ] Step 1: Write RED API-client tests.

Stub fetch with a response exposing blob(), call the helper, and assert the URL, GET method, credentials, and no officer/integration header. Add a non-OK response test that dispatches the existing unauthorized event for 401 and throws ApiError.

- [ ] Step 2: Run both web API tests and confirm RED.

~~~
npm run test --workspace @gemastik/dukcapil-web -- tests/api.test.tsx
npm run test --workspace @gemastik/dpmptsp-web -- tests/api.test.tsx
~~~

- [ ] Step 3: Implement the helper and detail-card action.

In each ApplicationDetailPage, track downloadingDocumentId and documentError. Render Unduh {filename} only when document_id exists, disable that button while active, invoke the helper, and show a safe error alert on failure. Metadata-only legacy rows render a non-action “Berkas belum tersedia” label.

- [ ] Step 4: Add RED component tests for the action.

Change one authenticated detail fixture in each portal to include document_id: "doc-1" and a PDF metadata row. Assert the detail screen renders Unduh surat..., clicking it calls the mocked fetch helper path, and a legacy row still has no download action.

- [ ] Step 5: Run both web suites GREEN.

~~~
npm run test --workspace @gemastik/dukcapil-web
npm run test --workspace @gemastik/dpmptsp-web
~~~

### Task 7: Make both admin shells sticky and verify rendered behavior

**Files:**
- Modify: systems/dukcapil/web/src/styles.css
- Modify: systems/dpmptsp/web/src/styles.css
- Modify: systems/dukcapil/web/tests/app.test.tsx
- Modify: systems/dpmptsp/web/tests/app.test.tsx

**Interfaces:**
- Desktop sidebar remains a flex column with position: sticky; top: 0; height: 100vh; overflow-y: auto; align-self: flex-start.
- Topbar uses position: sticky; top: 0; z-index: 4; and a solid theme background.
- The existing @media (max-width: 680px) fixed drawer rules remain later in the stylesheet and continue to win for .sidebar.

- [ ] Step 1: Add CSS contract assertions to the web test or browser check.

Keep unit assertions focused on the rendered download action; use browser verification in Task 8 for computed position, top, and scroll position because jsdom does not lay out sticky elements.

- [ ] Step 2: Apply the minimal sticky rules and document-action styles.

Add theme-specific solid backgrounds, border/shadow only as needed to separate the sticky topbar from content, and styles for the document action row/button without changing the existing visual identity or mobile drawer transition.

- [ ] Step 3: Run web tests, lint, and typecheck for both portals.

~~~
npm run test --workspace @gemastik/dukcapil-web
npm run test --workspace @gemastik/dpmptsp-web
npm run lint --workspace @gemastik/dukcapil-web
npm run lint --workspace @gemastik/dpmptsp-web
npm run typecheck --workspace @gemastik/dukcapil-web
npm run typecheck --workspace @gemastik/dpmptsp-web
~~~

### Task 8: Full verification and browser QA

**Files:**
- Inspect: all changed files and git diff
- Use: systems/dukcapil/web and systems/dpmptsp/web Vite dev servers
- Use: scripts/with_server.py --help before the first helper invocation

- [ ] Step 1: Run the required test helper help command.

~~~
python /home/faishal/.agents/skills/webapp-testing/scripts/with_server.py --help
~~~

- [ ] Step 2: Run repository checks relevant to the change.

~~~
npm test
npm run lint
npm run typecheck
npm run verify:layout
~~~

If the full repository suite exposes unrelated baseline failures, record the exact failing command and run all changed-package suites separately; do not mask or delete unrelated tests.

- [ ] Step 3: Launch each portal with the existing development compose or Vite configuration.

Use the existing local development credentials only in the local browser session. For each portal, authenticate, open an application detail with a stored document, confirm the document action is visible, click it, and verify the response bytes are downloaded with the expected filename.

- [ ] Step 4: Verify sticky behavior in Chromium.

At desktop width, inspect computed styles for .sidebar and .admin-topbar, record position === "sticky", scroll the main page, and assert both elements’ bounding boxes retain the viewport-relative top position. At mobile width, assert the sidebar still uses position === "fixed" and opens from the menu button.

- [ ] Step 5: Review the diff, remove temporary QA artifacts, and report evidence.

Run:

~~~
git diff --check
git status --short
git log -8 --oneline
~~~

Report the focused test counts, full-check results, browser download/sticky observations, and any pre-existing failures with their exact output.
