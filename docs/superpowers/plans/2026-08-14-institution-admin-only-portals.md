# Institution Admin-Only Portals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ubah web Dukcapil dan DPMPTSP menjadi workspace admin-only berbasis username/password, menghapus seluruh kanal publik langsung, dan mempertahankan layanan warga hanya melalui MCP dengan kanal Integration API terautentikasi.

**Architecture:** Setiap instansi tetap memiliki API, database, MCP server, dan web yang terpisah. MCP memakai `X-Integration-Token` ke `/integration/v1/*`, sedangkan browser admin memakai cookie JWT `HttpOnly` ke `/api/auth/*` dan `/api/admin/*`; browser tidak pernah menerima token integrasi atau officer token. Web Dukcapil memakai adaptasi Asana light-mode, sementara web DPMPTSP memakai adaptasi Linear dark-only.

**Tech Stack:** FastAPI, SQLModel, Alembic marker migrations, bcrypt via Passlib, python-jose JWT, React 19, Vite, TypeScript, Vitest, Testing Library, MCP SDK, Zod, Docker Compose.

## Global Constraints

- “Tidak ada endpoint anonim yang mengembalikan katalog, persyaratan, status, atau menerima pengajuan.”
- “Endpoint health tetap dapat dibaca oleh infrastruktur karena tidak mengekspos kemampuan layanan atau data operasional.”
- “Browser tidak menerima integration token, MCP bearer token, officer token, database credential, atau secret lain.”
- “Keputusan `approved` dan `rejected` tetap hanya dapat dilakukan petugas yang telah login.”
- “Dukcapil dan DPMPTSP memiliki tabel user, secret penandatanganan sesi, cookie, origin allowlist, database, migrasi, dan deployment sendiri.”
- “Cookie sesi menggunakan `HttpOnly`, `Secure` di production, `SameSite=Lax` atau kebijakan yang lebih ketat jika deployment memungkinkan, path `/`, dan masa berlaku terbatas.”
- “Route lama tidak dialihkan ke kanal baru. Ia mengembalikan `404`.”
- “Tidak ada copy seperti `layanan warga`, `mulai pengajuan`, `lacak pengajuan`, atau link kembali ke beranda publik.”
- “Dashboard menampilkan angka operasional yang benar-benar tersedia dari API, bukan statistik demo hard-coded.”
- “List endpoint hanya mengembalikan projection yang dimasking. Detail lengkap memerlukan sesi admin aktif.”
- “Dokumen tetap privat; daftar hanya menerima metadata aman dan detail tidak membuat URL publik permanen.”
- “CORS wildcard dihentikan. Admin origin dikonfigurasi eksplisit per instansi.”
- “Semua mutation berbasis cookie memerlukan origin tepercaya.”
- “Tidak ada credential, data warga nyata, atau URL dokumen publik dalam source, bundle, seed, screenshot, test, atau log.”
- Dukcapil memakai canvas putih, hairline `#e7e7e7`, indigo `#222875`, near-black pill CTA `#0d0d0d`, pale sky `#cbefff`, dan coral hanya untuk chip/label.
- DPMPTSP memakai canvas `#010102`, surface ladder `#0f1011`, `#141516`, `#18191a`, `#191a1b`, hairline `#23252a`, serta lavender tunggal `#5e6ad2` tanpa drop shadow.
- Layout harus tetap usable mulai 320px, memiliki focus ring, label/ARIA yang eksplisit, dan menghormati `prefers-reduced-motion`.

---

## File Map

API Dukcapil dan DPMPTSP memiliki file yang sengaja paralel tetapi tidak diimpor silang:

- `systems/<instansi>/api/app/config.py` — setting database, token integration, session, cookie, origin, bootstrap admin.
- `systems/<instansi>/api/app/models.py` — tabel aplikasi/event dan tabel `AdminUser` lokal.
- `systems/<instansi>/api/app/schemas.py` — request/response auth, admin list/detail/decision, dan schema integration.
- `systems/<instansi>/api/app/security.py` — bcrypt, JWT cookie, trusted-origin, rate-limit login, dan dependency sesi.
- `systems/<instansi>/api/app/main.py` — route health, Integration API, Auth API, Admin API; tidak mendaftarkan route publik/officer.
- `systems/<instansi>/api/alembic/versions/0002_admin_auth.py` — marker migration untuk tabel admin.
- `systems/<instansi>/api/tests/conftest.py` — isolated SQLite, env setting, fixture login/admin/integration.
- `systems/<instansi>/api/tests/test_admin_api.py` — auth, CSRF origin, projection, detail, decision, audit, expiry.
- `systems/<instansi>/api/tests/test_integration.py` dan `test_services.py` — Integration API dengan katalog/requirements yang ikut terlindungi.

MCP client hanya mengganti path katalog:

- `systems/dukcapil/mcp-server/src/institution/client.ts`
- `systems/dpmptsp/mcp-server/src/institution/client.ts`
- test client masing-masing untuk memastikan header dan path Integration API.

Web admin tiap instansi akan dipecah agar route/auth/data tidak bercampur dengan markup:

- `systems/<instansi>/web/src/api.ts` — same-origin `credentials: "include"`, typed error, auth/admin requests.
- `systems/<instansi>/web/src/auth.tsx` — `AuthProvider`, `useAuth`, dan `ProtectedRoute`.
- `systems/<instansi>/web/src/components/DecisionDialog.tsx` — dialog alasan wajib, keyboard/focus return.
- `systems/<instansi>/web/src/App.tsx` — route table dan page composition admin-only.
- `systems/<instansi>/web/src/styles.css` — token visual Asana atau Linear, responsive shell, reduced motion.
- `systems/<instansi>/web/tests/api.test.tsx` dan `app.test.tsx` — cookie requests, route guard, loading/error/decision/no-public-content.

Deployment/docs:

- `systems/<instansi>/api/requirements.txt` — Passlib bcrypt dan python-jose.
- `systems/<instansi>/.env.example`, `compose.yml`, `compose.dev.yml` — admin bootstrap/session/origin; officer token dihapus.
- `systems/<instansi>/README.md` — dua kanal tersisa dan runbook bootstrap/rotasi/recovery.

---

### Task 1: Tambahkan model admin, konfigurasi sesi, dan dependency keamanan

**Files:**
- Modify: `systems/dukcapil/api/requirements.txt`, `systems/dpmptsp/api/requirements.txt`
- Modify: `systems/dukcapil/api/app/config.py`, `systems/dpmptsp/api/app/config.py`
- Modify: `systems/dukcapil/api/app/models.py`, `systems/dpmptsp/api/app/models.py`
- Modify: `systems/dukcapil/api/app/schemas.py`, `systems/dpmptsp/api/app/schemas.py`
- Modify: `systems/dukcapil/api/app/security.py`, `systems/dpmptsp/api/app/security.py`
- Create: `systems/dukcapil/api/alembic/versions/0002_admin_auth.py`
- Create: `systems/dpmptsp/api/alembic/versions/0002_admin_auth.py`
- Modify: `systems/dukcapil/api/tests/conftest.py`, `systems/dpmptsp/api/tests/conftest.py`
- Create: `systems/dukcapil/api/tests/test_auth_security.py`
- Create: `systems/dpmptsp/api/tests/test_auth_security.py`

**Interfaces:**
- Produces `Settings` fields `admin_username`, `admin_password`, `session_secret`, `session_expire_minutes`, `cookie_secure`, `cookie_samesite`, `cookie_domain`, `admin_origins`, and `login_rate_limit_per_minute`.
- Produces `AdminUser` fields `id`, `username`, `hashed_password`, `is_active`, `created_at`, `updated_at`.
- Produces `create_access_token(subject: str) -> str`, `get_current_admin(request: Request, session: Session) -> AdminUser`, `require_trusted_origin(request: Request) -> None`, and `bootstrap_admin(engine) -> None` independently in each instansi.
- Produces schemas `LoginRequest`, `AdminRead`, `AdminDecision`, `AdminListQuery`/pagination fields, and `StatusRequest` unchanged for MCP.

- [ ] **Step 1: Write failing auth tests**

```python
def test_login_sets_http_only_cookie_and_me(client):
    response = client.post("/api/auth/login", json={"username": "admin-test", "password": "password-test-123"})
    assert response.status_code == 200
    assert "HttpOnly" in response.headers["set-cookie"]
    assert client.get("/api/auth/me").json()["username"] == "admin-test"

def test_wrong_login_is_generic_and_does_not_set_cookie(client):
    response = client.post("/api/auth/login", json={"username": "missing", "password": "wrong"})
    assert response.status_code == 401
    assert "missing" not in response.text
    assert "access_token=" not in response.headers.get("set-cookie", "")

def test_admin_mutation_requires_trusted_origin(client):
    response = client.post("/api/auth/login", headers={"Origin": "https://evil.example"}, json={"username": "admin-test", "password": "password-test-123"})
    assert response.status_code == 403
```

- [ ] **Step 2: Run both auth test files to verify the new routes fail**

Run: `pytest -q systems/dukcapil/api/tests/test_auth_security.py systems/dpmptsp/api/tests/test_auth_security.py`

Expected: FAIL because the admin model, settings, and auth dependencies do not exist.

- [ ] **Step 3: Add bcrypt/JWT dependencies and per-instansi settings**

Add `passlib[bcrypt]==1.7.4` and `python-jose[cryptography]==3.5.0`. Read all values from the instansi-prefixed environment, reject production configuration without a strong session secret or secure cookie, normalize comma-separated origins, and keep `officer_token` out of settings.

- [ ] **Step 4: Add the local admin table and schemas**

Use `AdminUser.__tablename__ = "dukcapil_admin_users"` and `"dpmptsp_admin_users"`; hash only with Passlib bcrypt, make username unique, and include `is_active` so a disabled account cannot authenticate. Add `0002_admin_auth.py` with `down_revision = "0001_initial"` and an explicit `op.create_table` marker matching the SQLModel fields.

- [ ] **Step 5: Implement security helpers and idempotent bootstrap**

Use JWT `sub=username`, `exp`, configured algorithm `HS256`, and the per-instansi secret. Set cookie `access_token` with `httponly=True`, configured `secure`, configured `samesite`, configured domain/path `/`, and max-age. Compare wrong credentials with the same generic `"Username atau password salah"` response. Enforce the configured admin origin on every non-safe cookie mutation and use a bounded in-memory login counter keyed by client IP for the MVP.

- [ ] **Step 6: Run auth tests and commit**

Run: `pytest -q systems/dukcapil/api/tests/test_auth_security.py systems/dpmptsp/api/tests/test_auth_security.py`

Expected: PASS.

```bash
git add systems/dukcapil/api systems/dpmptsp/api
git commit -m "feat: add isolated institution admin authentication"
```

### Task 2: Cut over both FastAPI APIs to Integration + Admin channels

**Files:**
- Modify: `systems/dukcapil/api/app/main.py`, `systems/dpmptsp/api/app/main.py`
- Modify: `systems/dukcapil/api/app/schemas.py`, `systems/dpmptsp/api/app/schemas.py`
- Create: `systems/dukcapil/api/tests/test_admin_api.py`, `systems/dpmptsp/api/tests/test_admin_api.py`
- Modify: `systems/dukcapil/api/tests/test_integration.py`, `systems/dpmptsp/api/tests/test_integration.py`
- Modify: `systems/dukcapil/api/tests/test_services.py`, `systems/dpmptsp/api/tests/test_services.py`

**Interfaces:**
- Admin routes are `GET /api/admin/dashboard/summary`, `GET /api/admin/applications`, `GET /api/admin/applications/{ticket_number}`, and `POST /api/admin/applications/{ticket_number}/decision`.
- Integration catalog routes are `GET /integration/v1/services` and `GET /integration/v1/services/{service_code}/requirements`, both requiring `X-Integration-Token`.
- Admin list returns `{items, total, page, page_size}` with `ticket_number`, `service_code`, masked `applicant`, `status`, `created_at`, `updated_at` only.
- Admin detail returns the safe projection plus parsed `payload`, `documents` metadata, and append-only events; no document URL is emitted.
- Admin decision trusts the authenticated admin from the cookie, accepts only `under_review|approved|rejected` and a trimmed reason of 3–1000 characters, records `actor_admin_id` in the event model, and ignores actor fields from JSON.

- [ ] **Step 1: Replace old route tests with 404 boundary tests**

```python
def test_public_and_officer_routes_are_removed(client):
    assert client.get("/api/services").status_code == 404
    assert client.get("/api/services/birth_certificate/requirements").status_code == 404
    assert client.post("/api/public/status", json={}).status_code == 404
    assert client.get("/api/officer/applications", headers={"X-Officer-Token": "officer-secret"}).status_code == 404
```

Add equivalent DPMPTSP assertions and change catalog/requirements tests to call `/integration/v1/...` with the integration header.

- [ ] **Step 2: Add failing admin API behavior tests**

Cover anonymous `401`, successful login, dashboard counts, combined status/service/search filters, page-size cap of 50, masked list output, full detail only after login, invalid/stale transition `409`, blank decision reason `422`, audit actor/reason, login origin rejection, and expired/disabled session `401`.

- [ ] **Step 3: Add authenticated route dependencies and integration catalog routes**

Keep `GET /api/health` public. Move the catalog and requirements handlers to `/integration/v1`, attach `Depends(require_integration_token)`, and delete the `/api/public/*`, `/api/services*`, and `/api/officer/*` handlers instead of redirecting them. Change CORS to `allow_origins=settings.admin_origins`, `allow_credentials=True`, explicit `GET/POST/OPTIONS`, and `Content-Type`/`Accept` headers.

- [ ] **Step 4: Add admin projection/query helpers and dashboard**

Implement server-side `status`, `service_code`, `search`, `page`, and `page_size` validation. Search only ticket number and the masked safe name source; never accept a payload field selector. Compute total/queued/under-review/approved/rejected from the application table and query events in append-only order.

- [ ] **Step 5: Add detail and decision endpoints**

Parse stored JSON into a detail response with document filename/mime/size metadata only. For decisions, resolve the current admin through `get_current_admin`, validate the domain transition, update `updated_at`, append an event with the admin ID and reason, and return the fresh detail. Return `409` without mutation if the state is terminal or stale.

- [ ] **Step 6: Run API suites and commit**

Run: `pytest -q systems/dukcapil/api/tests systems/dpmptsp/api/tests`

Expected: PASS, including 404 checks for all removed routes and no cross-instansi table names.

```bash
git add systems/dukcapil/api systems/dpmptsp/api
git commit -m "feat: expose authenticated integration and admin APIs"
```

### Task 3: Point both MCP clients at the authenticated catalog contract

**Files:**
- Modify: `systems/dukcapil/mcp-server/src/institution/client.ts`
- Modify: `systems/dpmptsp/mcp-server/src/institution/client.ts`
- Modify: `systems/dukcapil/mcp-server/tests/client.test.ts`
- Modify: `systems/dpmptsp/mcp-server/tests/client.test.ts`

**Interfaces:**
- `InstitutionApiClient.listServices(signal)` calls `GET /integration/v1/services` with `X-Integration-Token`.
- `InstitutionApiClient.getRequirements(serviceCode, signal)` calls `GET /integration/v1/services/{encoded service_code}/requirements` with the same header.
- MCP tool names and schemas in `server.ts` remain unchanged.

- [ ] **Step 1: Add path assertions before implementation**

```ts
it("uses the authenticated integration catalog path", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response("[]", { status: 200 }))
  vi.stubGlobal("fetch", fetchMock)
  await new InstitutionApiClient({ baseUrl: "http://institution.test", token }).listServices(signal())
  expect(fetchMock.mock.calls[0]?.[0]).toBe("http://institution.test/integration/v1/services")
})
```

Add the requirements path and assert both requests include `X-Integration-Token` and never `Authorization`.

- [ ] **Step 2: Change only the two catalog paths**

Keep validation, submission, status, idempotency, error mapping, tool names, output envelope, and metadata untouched so Platform discovery remains compatible.

- [ ] **Step 3: Run MCP tests/build and commit**

Run: `npm test -- --run` and `npm run build` in each MCP directory.

Expected: PASS with the same nine qualified tools per instansi.

```bash
git add systems/dukcapil/mcp-server systems/dpmptsp/mcp-server
git commit -m "feat: route institution MCP catalogs through integration API"
```

### Task 4: Replace Dukcapil web with an admin-only Asana workspace

**Files:**
- Replace: `systems/dukcapil/web/src/api.ts`
- Create: `systems/dukcapil/web/src/auth.tsx`
- Create: `systems/dukcapil/web/src/components/DecisionDialog.tsx`
- Replace: `systems/dukcapil/web/src/App.tsx`
- Replace: `systems/dukcapil/web/src/styles.css`
- Replace: `systems/dukcapil/web/tests/api.test.tsx`
- Replace: `systems/dukcapil/web/tests/app.test.tsx`

**Interfaces:**
- `apiFetch<T>(path, init?)` always uses `credentials: "include"`, parses safe error messages, and emits an `AUTH_UNAUTHORIZED_EVENT` on `401`.
- `AuthProvider` exposes `{ user, isLoading, isAuthenticated, login(username, password), logout() }` and checks `/api/auth/me` once on mount.
- `ProtectedRoute` renders a neutral loading state while auth is pending, redirects anonymous users to `/admin/login`, and never renders queue data before auth succeeds.
- `DecisionDialog` accepts `{ application, nextStatus, open, onClose, onSubmit, busy, error }`, requires a non-blank reason, traps Escape/focus, and returns focus to its trigger.

- [ ] **Step 1: Replace API tests with cookie/no-token assertions**

```tsx
it("uses the admin cookie and never sends an officer token", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ items: [], total: 0 }) })
  vi.stubGlobal("fetch", fetchMock)
  await listApplications({ page: 1, pageSize: 25 })
  const [, request] = fetchMock.mock.calls[0] as [string, RequestInit]
  expect(request.credentials).toBe("include")
  expect(JSON.stringify(request.headers)).not.toContain("Officer")
})
```

Test login, logout, summary, detail, decision, 401 event, 409, and 422 mapping.

- [ ] **Step 2: Implement typed API and auth provider**

Use same-origin paths only; `VITE_API_BASE_URL` may provide a deployment prefix but never a token. Clear the password input after login failure, keep generic errors, and redirect on the unauthorized event without a loop.

- [ ] **Step 3: Add route table and admin shell**

Use `window.history.pushState`/`popstate` for the small Vite app: `/` redirects to `/admin` only when authenticated, otherwise `/admin/login`; `/admin`, `/admin/applications`, and `/admin/applications/:ticketNumber` are the only data routes; all other paths render a not-found state. Add sidebar, topbar, account menu, logout, and explicit “Workspace Admin Dukcapil” copy.

- [ ] **Step 4: Add dashboard, list, detail, and decision dialog**

Load summary/list only inside protected pages. Show operational counts from the API, masked applicant projection, safe filters, empty/error/retry states, a timeline, private document metadata, and only valid state actions. Disable mutation while pending; on `409` reload detail and announce the conflict; on `422` place the reason error next to the textarea.

- [ ] **Step 5: Apply Asana visual tokens and responsive behavior**

Use white canvas, `#e7e7e7` hairlines, indigo sidebar/panel `#222875`, black pill primary CTA `#0d0d0d`, white pill secondary actions, `#cbefff` informational callout, coral only for contextual chips, no shadows, 10–16px cards, and Ghost/Helvetica/TWK fallbacks. At 320px collapse the sidebar into a labeled menu button and render application rows as cards.

- [ ] **Step 6: Run Dukcapil web checks and commit**

Run: `npm test -- --run`, `npm run typecheck`, `npm run lint`, and `npm run build` in `systems/dukcapil/web`.

Expected: PASS; tests prove no citizen catalog/form/tracking/token UI is present and unauthenticated root resolves to login.

```bash
git add systems/dukcapil/web
git commit -m "feat: build Dukcapil Asana-style admin workspace"
```

### Task 5: Replace DPMPTSP web with an admin-only Linear workspace

**Files:**
- Replace: `systems/dpmptsp/web/src/api.ts`
- Create: `systems/dpmptsp/web/src/auth.tsx`
- Create: `systems/dpmptsp/web/src/components/DecisionDialog.tsx`
- Replace: `systems/dpmptsp/web/src/App.tsx`
- Replace: `systems/dpmptsp/web/src/styles.css`
- Replace: `systems/dpmptsp/web/tests/api.test.tsx`
- Replace: `systems/dpmptsp/web/tests/app.test.tsx`

**Interfaces:**
- Match Task 4 API/auth interfaces locally; do not import Dukcapil code or share runtime state.
- Use DPMPTSP service labels and `DPM-` ticket display while keeping the same admin response shape.

- [ ] **Step 1: Add failing route/auth/no-token tests**

Assert `/` without a session renders “Masuk ke Workspace Admin DPMPTSP”, no service cards/form/tracking labels exist, `fetch` uses credentials, and the initial queue is empty until the authenticated API response.

- [ ] **Step 2: Implement the local auth/API layer and protected routes**

Implement the same request/error/401 behavior as Dukcapil with DPMPTSP-specific labels, no shared auth package, and no officer-token field or header.

- [ ] **Step 3: Implement dashboard/list/detail/timeline/decision**

Keep service filters for `research_clearance`, `advertisement_permit`, and `health_worker_permit`; preserve the external-handoff note as an internal metadata label only, never as a public application link.

- [ ] **Step 4: Apply Linear visual tokens and responsive behavior**

Use `#010102` canvas, surface ladder `#0f1011`/`#141516`/`#18191a`/`#191a1b`, hairline `#23252a`, lavender `#5e6ad2` only for active/primary/focus, 8px rounded rectangles for actions, pill badges only for status, mono ticket IDs, negative tracking, and no drop shadow. Switch sidebar to a drawer/card list below the tablet breakpoint and honor reduced motion.

- [ ] **Step 5: Run DPMPTSP web checks and commit**

Run: `npm test -- --run`, `npm run typecheck`, `npm run lint`, and `npm run build` in `systems/dpmptsp/web`.

Expected: PASS with no public-content DOM or route assertions.

```bash
git add systems/dpmptsp/web
git commit -m "feat: build DPMPTSP Linear-style admin workspace"
```

### Task 6: Update deployment, environment, and operator documentation

**Files:**
- Modify: `systems/dukcapil/.env.example`, `systems/dpmptsp/.env.example`
- Modify: `systems/dukcapil/compose.yml`, `systems/dpmptsp/compose.yml`
- Modify: `systems/dukcapil/compose.dev.yml`, `systems/dpmptsp/compose.dev.yml`
- Modify: `systems/dukcapil/README.md`, `systems/dpmptsp/README.md`
- Modify: `docs/operations/monorepo-compose.md` if it names officer/public institution routes

**Interfaces:**
- Production env requires per-instansi `*_ADMIN_USERNAME`, `*_ADMIN_PASSWORD`, `*_SESSION_SECRET`, `*_SESSION_EXPIRE_MINUTES`, `*_COOKIE_SECURE`, `*_COOKIE_SAMESITE`, `*_COOKIE_DOMAIN`, and `*_ADMIN_ORIGINS` in addition to integration/MCP credentials.
- Compose passes admin origin/cookie/session settings only to the corresponding API and never to the web bundle.

- [ ] **Step 1: Add config contract checks**

Add a repository test or shell verification that every compose file contains the admin env names, no `*_OFFICER_TOKEN`, no wildcard CORS setting, and no web environment variable containing integration/MCP credentials.

- [ ] **Step 2: Replace env examples and Compose wiring**

Use clearly non-secret example values, require production session/integration/MCP secrets, set local origins to the local web URL, and remove officer-token variables from both API and dev service definitions.

- [ ] **Step 3: Rewrite READMEs as two-channel runbooks**

Document MCP-only warga flow, admin login/bootstrap, cookie/origin requirements, session-secret rotation, disabled-account recovery, private document policy, API probes, and separate failure logging without credentials or payloads.

- [ ] **Step 4: Run Compose/config verification and commit**

Run: `docker compose -f systems/dukcapil/compose.yml config`, `docker compose -f systems/dpmptsp/compose.yml config`, and the repository config test.

Expected: valid service graphs with API health dependencies and no officer-token/browser path.

```bash
git add systems/dukcapil systems/dpmptsp docs/operations
git commit -m "docs: document institution admin and MCP-only operations"
```

### Task 7: Run cross-channel acceptance and security verification

**Files:**
- Create: `systems/dukcapil/api/tests/test_admin_mcp_boundary.py`
- Create: `systems/dpmptsp/api/tests/test_admin_mcp_boundary.py`
- Modify: `systems/dukcapil/mcp-server/tests/client.test.ts`, `systems/dpmptsp/mcp-server/tests/client.test.ts` if boundary coverage needs a shared fixture update
- Create or modify: repository verification script under `scripts/verify-institution-admin-only.sh`

**Interfaces:**
- Verification must exercise both applications independently: integration catalog/requirements/validate/submit/status, admin login/list/detail/decision, removed-route 404, and MCP header/path behavior.

- [ ] **Step 1: Write acceptance assertions**

Assert one synthetic submission per instansi through Integration API, status read through the same token, admin decision through cookie, subsequent MCP status change, and that the other database/schema remains untouched. Assert response text and built web assets contain neither integration/officer secrets nor citizen portal labels.

- [ ] **Step 2: Run focused API/MCP/web suites**

Run:

```bash
pytest -q systems/dukcapil/api/tests systems/dpmptsp/api/tests
(cd systems/dukcapil/mcp-server && npm test -- --run && npm run build)
(cd systems/dpmptsp/mcp-server && npm test -- --run && npm run build)
(cd systems/dukcapil/web && npm test -- --run && npm run typecheck && npm run lint && npm run build)
(cd systems/dpmptsp/web && npm test -- --run && npm run typecheck && npm run lint && npm run build)
```

- [ ] **Step 3: Run repository/config and route scans**

Run:

```bash
./scripts/verify-institution-admin-only.sh
rg -n "/api/public|/api/services|/api/officer|X-Officer-Token|DUKCAPIL_OFFICER_TOKEN|DPMPTSP_OFFICER_TOKEN|window\.prompt" systems/dukcapil systems/dpmptsp
```

Expected: only deliberate 404 test strings or migration documentation remain; no runtime route, web label, officer header, or prompt implementation remains.

- [ ] **Step 4: Run Compose probes and record evidence**

Run both Compose `config` commands and, when Docker is available, `up -d`, health probes, and authenticated smoke requests. Capture only statuses/route names, never cookies, secrets, payloads, or document URLs.

- [ ] **Step 5: Commit verification tooling and final changes**

```bash
git add systems/dukcapil systems/dpmptsp scripts/verify-institution-admin-only.sh
git commit -m "test: verify admin-only institution boundaries"
```

## Self-Review Checklist

- Every requirement in the design spec maps to Tasks 1–7: authentication/expiry/origin, Integration API protection, old-route 404, MCP compatibility, two distinct visual systems, admin dashboard/list/detail/decision, privacy, responsive/a11y, Compose/docs, and acceptance verification.
- No task introduces a shared auth/business runtime between institutions.
- Types and endpoint names are consistent: `AdminUser`, `AdminRead`, `AdminDecision`, `/api/admin/applications`, `/integration/v1/services`, and `access_token` are used consistently across API, web, tests, and docs.
- The only intentional browser credential is the `HttpOnly` session cookie; integration/MCP/officer tokens are never accepted by web code.
- Any implementation deviation must update the spec and this plan before code is merged.
