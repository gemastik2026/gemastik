# Gov-Agent MVP Acceptance and Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Membuktikan secara otomatis dan dapat diaudit bahwa seluruh 16 kriteria penerimaan `README.md`, privacy/security boundaries, federated readiness, PPID vertical slices, dan desain `atlassian.design.md` benar-benar berfungsi pada desktop/mobile serta environment hosted/credentialed.

**Architecture:** Reference fixture membangun PPID agent/config/knowledge/tool mapping melalui public management boundary tanpa menambah global business rule. Evidence matrix menautkan setiap criterion ke unit/component/contract/integration/E2E test dan run metadata. Local CI wajib selalu berjalan; hosted, Ollama, adapter, worker, advisors, dan full E2E menjadi protected/manual-scheduled gate yang tidak boleh dianggap lulus bila di-skip.

**Tech Stack:** Vitest, Testing Library, Playwright desktop/mobile, axe-core, Supabase CLI/advisors, MCP contract client, Ollama/knowledge worker, GitHub Actions, dan Markdown evidence artifacts.

## Global Constraints

- Plan 00–05 harus selesai sebelum final sign-off; fixture preparation boleh dimulai lebih awal setelah contracts stabil.
- Tiga skill PPID adalah fixture acceptance saja. Test harus membuktikan agent non-PPID tidak diwajibkan memiliki skill tersebut.
- Jangan menggunakan data warga nyata. Semua NIK fixture adalah nilai sintetis 16 digit dan tetap tidak boleh muncul di output/log/evidence.
- Jangan memakai file PDF untracked pengguna sebagai fixture.
- Credentialed test yang skip karena env tidak tersedia berstatus `NOT RUN`, bukan PASS.
- Jangan menaruh secret, endpoint credential, capability, NIK, raw transcript, prompt, atau document bytes pada CI artifact.
- Release candidate memerlukan dua local full gates berturut-turut serta hosted/contract/E2E/advisor evidence pada commit SHA yang sama.
- Visual conformance menguji semantic tokens, roles, focus, responsive behavior, dan selected representative screenshots; bukan pixel-clone Atlassian.

---

### Task 1: Buat idempotent PPID MVP acceptance fixture

**Files:**
- Create: `scripts/seed-ppid-mvp-fixture.ts`
- Create: `tests/fixtures/ppid-mvp.ts`
- Create: `tests/fixtures/knowledge/ppid-prosedur.md`
- Create: `tests/fixtures/knowledge/ppid-keberatan.md`
- Create: `tests/fixtures/knowledge/ppid-status.md`
- Create: `tests/unit/ppid-mvp-fixture.test.ts`
- Modify: `package.json`

**Interfaces:**

Fixture creates on confirmed non-production target:

- one PPID institution/agent;
- exactly three fixture skills: permohonan informasi, keberatan informasi, pelacakan status;
- generic v2 access policies and declared resources;
- mapped reference adapter capabilities;
- three official synthetic knowledge sources with citations;
- institution-declared required scenarios;
- published active Snapshot v2 through normal publication service.

Script contract:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run fixture:ppid-mvp
```

It is idempotent by stable fixture keys, refuses production/unknown target, and outputs only safe object IDs/status counts.

- [ ] **Step 1: Tulis fixture RED tests**

Cover refusal without confirmation, idempotent plan, no global schema mutation, three skills only inside fixture module, mutation mapping requires confirmation, public lookup policy excludes NIK projection, and synthetic source references.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/ppid-mvp-fixture.test.ts
```

- [ ] **Step 3: Implement fixture builder and knowledge files**

Use services/RPCs already used by management control plane. Do not insert around RLS/publication invariants except setup identity helper already used by E2E fixtures.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/ppid-mvp-fixture.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add scripts/seed-ppid-mvp-fixture.ts tests/fixtures/ppid-mvp.ts tests/fixtures/knowledge package.json package-lock.json tests/unit/ppid-mvp-fixture.test.ts
git commit -m "test: add federated PPID MVP fixture"
```

### Task 2: Build deterministic acceptance harness

**Files:**
- Create: `tests/e2e/helpers/gov-agent-fixture.ts`
- Create: `tests/e2e/helpers/runtime-evidence.ts`
- Create: `tests/unit/runtime-evidence.test.ts`
- Modify: `playwright.config.ts`
- Modify: `vitest.config.ts`
- Modify: `package.json`
- Create: `docs/quality/gov-agent-mvp-test-environments.md`

**Interfaces:**

Add scripts:

```json
"test:contract": "vitest run tests/contract",
"test:acceptance": "playwright test tests/e2e/gov-agent-mvp.spec.ts",
"verify:local": "npm run typecheck && npm run lint && npm test && npm run build",
"verify:hosted": "npm run test:integration && npm run test:contract && npm run test:acceptance"
```

Harness starts/stops reference adapter and optionally knowledge worker with unique temp data path, applies fixture, captures safe correlation IDs, and cleans test-owned rows/data. Ollama output may use deterministic contract stub for most browser journeys; at least one credentialed contract path uses real model.

- [ ] **Step 1: Tulis harness lifecycle RED tests**

Cover unique temp file, port readiness timeout, teardown on failure, no untracked user file access, correlation ID sanitization, and skip classification `NOT_RUN`.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-evidence.test.ts
```

- [ ] **Step 3: Implement harness/config/scripts**

Do not add fixed sleep; poll health with bounded timeout. Document exact required env and which test is deterministic vs credentialed.

- [ ] **Step 4: Verify configuration**

```bash
npm test -- tests/unit/runtime-evidence.test.ts tests/project-contract.test.ts
npx playwright test --list
```

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/helpers tests/unit/runtime-evidence.test.ts playwright.config.ts vitest.config.ts package.json package-lock.json docs/quality/gov-agent-mvp-test-environments.md
git commit -m "test: establish Gov-Agent acceptance harness"
```

### Task 3: Automate README acceptance criteria 1–8

**Files:**
- Create: `tests/e2e/gov-agent-mvp.spec.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`

- [ ] **Step 1: Implement AC-01 routing dan AC-02 skill-selection tests**

Free text selects PPID agent and correct skill; ambiguous input asks clarification. Assert visible institution/agent and consent before context transfer.

- [ ] **Step 2: Implement AC-03 grounded-answer dan AC-04 citation tests**

Procedural question uses scoped PPID knowledge and displays source title/location near claim.

- [ ] **Step 3: Implement AC-05 no-evidence test**

Uncovered procedure results in configured fallback/human handoff, not an invented procedural answer.

- [ ] **Step 4: Implement AC-06 cross-institution isolation test**

Add test-only second tenant/source with unique canary. Query PPID; assert canary absent from answer/citations/retrieval evidence. This is a security fixture, not product onboarding scope.

- [ ] **Step 5: Implement AC-07 field-collection dan AC-08 review-confirmation tests**

Submit invalid then valid fields one by one, edit review, prove no adapter mutation before explicit confirmation.

- [ ] **Step 6: Run desktop/mobile focused**

```bash
npx playwright test tests/e2e/gov-agent-mvp.spec.ts --grep "AC-0[1-8]" --project=desktop-chromium
npx playwright test tests/e2e/gov-agent-mvp.spec.ts --grep "AC-0[1-8]" --project=mobile-chromium
```

- [ ] **Step 7: Update matrix status/evidence and commit**

```bash
git add tests/e2e/gov-agent-mvp.spec.ts docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test: automate MVP acceptance criteria one through eight"
```

### Task 4: Automate README acceptance criteria 9–16

**Files:**
- Modify: `tests/e2e/gov-agent-mvp.spec.ts`
- Modify: `tests/e2e/agent-management.spec.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`

- [ ] **Step 1: Implement AC-09 MCP-submit dan AC-10 registration-source tests**

After confirmation, assert adapter mutation record exists and returned registration matches adapter repository; platform case reference alone does not contain official status.

- [ ] **Step 2: Implement AC-11 status test**

Change synthetic status inside adapter fixture, refresh Case View, and assert new status/timeline appears without platform DB status update.

- [ ] **Step 3: Implement AC-12 failure/unknown tests**

Simulate adapter definite failure and post-dispatch timeout. UI must not show success; unknown path reconciles read-only or offers human handoff, with one mutation record maximum.

- [ ] **Step 4: Implement AC-13 minimized context test**

Route through a test agent before PPID; assert PPID receives only consented summary/fields and unique unrelated transcript canary is absent.

- [ ] **Step 5: Implement AC-14 tenant admin isolation test**

Institution admin cannot view/edit/publish agent in another tenant through UI, action, or direct request.

- [ ] **Step 6: Implement AC-15 management lifecycle test**

Edit → test required declared scenarios → acknowledge warning → publish → active citizen behavior changes → knowledge reindex → technically compatible rollback. Also prove non-PPID agent publication does not require PPID skills.

- [ ] **Step 7: Implement AC-16 human decision test**

Fixture mutation creates submitted case only; response/UI never claims approval/denial decision unless adapter staff-controlled fixture status explicitly supplies it.

- [ ] **Step 8: Run desktop/mobile focused**

```bash
npx playwright test tests/e2e/gov-agent-mvp.spec.ts tests/e2e/agent-management.spec.ts --grep "AC-(09|10|11|12|13|14|15|16)" --project=desktop-chromium
npx playwright test tests/e2e/gov-agent-mvp.spec.ts --grep "AC-(09|10|11|12|13|14|15|16)" --project=mobile-chromium
```

- [ ] **Step 9: Update matrix and commit**

```bash
git add tests/e2e/gov-agent-mvp.spec.ts tests/e2e/agent-management.spec.ts docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test: automate MVP acceptance criteria nine through sixteen"
```

### Task 5: Test extended PPID public/objection journeys

**Files:**
- Create: `tests/e2e/ppid-public-case.spec.ts`
- Create: `tests/e2e/ppid-objection.spec.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`

- [ ] **Step 1: Public list and pagination**

Assert application/objection list, deterministic cursor paging, max 50 per page, “muat berikutnya” until `nextCursor: null` returns the complete fixture set exactly once, public projection fields, and no internal/private fields.

- [ ] **Step 2: Registration/NIK lookup**

Assert exact lookup, NIK only POST body, no NIK in page URL/DOM/console/network response/audit/runtime events/test artifact, max 10 results, and rate limit.

- [ ] **Step 3: Case View and documents**

Assert registration priority, status/actor/next action, all requested public columns, WIB timeline, public receipt/attachment, and private attachment 404.

- [ ] **Step 4: Objection and attachment**

Assert eligibility, adapter-controlled rejection, direct upload intent, completion acknowledgment, editable review, confirmation, idempotent create, official objection number, and staff decision boundary.

- [ ] **Step 5: Run tests**

```bash
npx playwright test tests/e2e/ppid-public-case.spec.ts tests/e2e/ppid-objection.spec.ts --project=desktop-chromium
npx playwright test tests/e2e/ppid-public-case.spec.ts tests/e2e/ppid-objection.spec.ts --project=mobile-chromium
```

- [ ] **Step 6: Commit**

```bash
git add tests/e2e/ppid-public-case.spec.ts tests/e2e/ppid-objection.spec.ts docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test: verify PPID public case and objection journeys"
```

### Task 6: Run privacy, security-boundary, dan failure audit suite

**Files:**
- Create: `tests/security/runtime-privacy.test.ts`
- Create: `tests/security/runtime-abuse.test.ts`
- Modify: `tests/integration/security-boundaries.test.ts`
- Modify: `tests/integration/runtime-data-security.test.ts`
- Create: `docs/quality/gov-agent-mvp-security-audit.md`

- [ ] **Step 1: Add privacy leakage tests**

Scan safe responses, DB event metadata, management audit, logs captured by test harness, browser storage, URLs, and artifacts for synthetic NIK/email/capability/upload tokens/document bytes. Verify encrypted rows do not contain plaintext canaries.

- [ ] **Step 2: Add abuse tests**

Cover capability guessing/wrong capability, stale revision replay, cross-session case reference, cross-tenant agent/tool/source IDs, prompt injection requesting tools/secrets, unmapped tool denial before network, oversized/invalid inputs, cursor abuse, rate limit bypass attempts, and document visibility bypass.

- [ ] **Step 3: Add transaction failure tests**

Cover adapter unavailable, pre/post-dispatch timeout, duplicate confirmation, idempotency conflict, reconciliation disagreement, audit append failure, retention worker storage failure, kill switch mid-flow, and session expiry.

- [ ] **Step 4: Run security suites**

```bash
npm test -- tests/security/runtime-privacy.test.ts tests/security/runtime-abuse.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/security-boundaries.test.ts tests/integration/runtime-data-security.test.ts
```

- [ ] **Step 5: Document evidence, not raw sensitive data**

Record commit SHA, commands, timestamp, pass/fail count, environment class, and sanitized finding/fix references. No secrets or canary values.

- [ ] **Step 6: Commit**

```bash
git add tests/security/runtime-privacy.test.ts tests/security/runtime-abuse.test.ts tests/integration/security-boundaries.test.ts tests/integration/runtime-data-security.test.ts docs/quality/gov-agent-mvp-security-audit.md
git commit -m "test: audit citizen runtime privacy and abuse boundaries"
```

### Task 7: Enforce `atlassian.design.md`, accessibility, dan responsive quality

**Files:**
- Create: `tests/e2e/gov-agent-accessibility.spec.ts`
- Create: `tests/e2e/gov-agent-visual.spec.ts`
- Modify: `tests/project-contract.test.ts`
- Create: `docs/quality/gov-agent-mvp-design-audit.md`

- [ ] **Step 1: Automated token/shape audit**

Assert exact semantic colors, Inter 400/500, card 20px, field 3–4px, pill restricted to interactive chip/button/badge, hairline cards, max width, touch target, and reduced-motion styles.

- [ ] **Step 2: Axe and keyboard journeys**

Run axe on empty dialog, routing, consent, field error, review, unknown failure, list, Case View, and attachment stages. Complete full journey keyboard-only; verify dialog trap/Escape/restoration and live-region announcements.

- [ ] **Step 3: Responsive/overflow checks**

At 320, 375, 768, and desktop widths assert no page/dialog horizontal overflow, composer remains usable, timeline readable, table scroll contained, and one primary action visible per phase.

- [ ] **Step 4: Representative screenshot review**

Capture deterministic empty conversation, review confirmation, Case View timeline, and warning checklist on desktop/mobile. Store only approved baselines under `tests/e2e/screenshots/`; never capture NIK or sensitive fixture values.

- [ ] **Step 5: Run gate**

```bash
npm test -- tests/project-contract.test.ts tests/components/gov-agent-accessibility.test.tsx
npx playwright test tests/e2e/gov-agent-accessibility.spec.ts tests/e2e/gov-agent-visual.spec.ts
```

- [ ] **Step 6: Document audit and commit**

```bash
git add tests/project-contract.test.ts tests/e2e/gov-agent-accessibility.spec.ts tests/e2e/gov-agent-visual.spec.ts tests/e2e/screenshots docs/quality/gov-agent-mvp-design-audit.md
git commit -m "test: audit Atlassian design and accessibility conformance"
```

### Task 8: Add CI gates tanpa false-green skips

**Files:**
- Create: `.github/workflows/verify.yml`
- Create: `.github/workflows/hosted-acceptance.yml`
- Modify: `package.json`
- Create: `scripts/assert-no-skipped-required-tests.ts`
- Create: `tests/unit/required-test-gate.test.ts`

**Interfaces:**

`verify.yml` on PR/push: install locked dependencies, typecheck, lint, unit/component tests, build, upload sanitized test summaries only.

`hosted-acceptance.yml` on protected manual/schedule: require confirmed non-production Supabase secrets, start adapter/Ollama tunnel or configured endpoint, run fixture/integration/contracts/E2E/advisors, and fail if required suite reports skipped/not-run.

Add package script:

```json
"test:required-gate": "tsx scripts/assert-no-skipped-required-tests.ts"
```

- [ ] **Step 1: Tulis RED required-test gate**

Parser fails when required file/suite contains skipped test or missing environment marker. Optional local contracts may skip but cannot produce release-ready status.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/required-test-gate.test.ts
```

- [ ] **Step 3: Implement workflows and parser**

Pin action major versions, use `npm ci`, minimal permissions, no PR-fork secrets, bounded timeouts, concurrency cancellation, and redact command output. Do not upload browser traces on privacy-test failure unless sanitized.

- [ ] **Step 4: Validate workflows locally**

```bash
npm test -- tests/unit/required-test-gate.test.ts tests/project-contract.test.ts
npm run verify:local
```

- [ ] **Step 5: Commit**

```bash
git add .github/workflows package.json package-lock.json scripts/assert-no-skipped-required-tests.ts tests/unit/required-test-gate.test.ts
git commit -m "ci: gate local and hosted MVP verification"
```

### Task 9: Produce final release evidence on one commit SHA

**Files:**
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`
- Modify: `docs/quality/gov-agent-mvp-security-audit.md`
- Modify: `docs/quality/gov-agent-mvp-design-audit.md`
- Create: `docs/quality/gov-agent-mvp-release-evidence.md`

- [ ] **Step 1: Record candidate SHA and ensure clean scoped worktree**

Do not stage/remove user PDF files. Record `git rev-parse HEAD`.

- [ ] **Step 2: Run local gate twice without code changes**

```bash
npm run verify:local
npm run verify:local
```

- [ ] **Step 3: Run DB and credentialed gates**

```bash
npx supabase db reset --local
npx supabase db lint --local --schema public,private --level error --fail-on error
npx supabase db advisors --local --type all --level warn --fail-on error
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
npm run test:contract
npm run test:acceptance
npx supabase db advisors --linked --type all --level warn --fail-on error
```

- [ ] **Step 4: Verify no required skip and all 16 criteria**

```bash
npm run test:required-gate
rg -n '^### AC-(0[1-9]|1[0-6])' docs/quality/gov-agent-mvp-acceptance.md
```

Expected: 16 headings, every status `passed`, every evidence references the same candidate SHA.

- [ ] **Step 5: Review readiness/audit boundaries manually**

Confirm:

- no PPID-specific global readiness rule;
- admin self-publish/rollback;
- warning acknowledgment audited;
- management audit/runtime events separated and sanitized;
- no NIK/private document leakage;
- official case state comes from adapter;
- staff remains decision-maker;
- Atlassian design audit passed desktop/mobile.

- [ ] **Step 6: Commit evidence only if no implementation changed since SHA**

```bash
git add docs/quality/gov-agent-mvp-acceptance.md docs/quality/gov-agent-mvp-security-audit.md docs/quality/gov-agent-mvp-design-audit.md docs/quality/gov-agent-mvp-release-evidence.md
git commit -m "docs: record Gov-Agent MVP release evidence"
```

If evidence commit changes candidate SHA, record both implementation SHA and evidence SHA explicitly; do not rerun implementation tests solely because Markdown evidence changed.
