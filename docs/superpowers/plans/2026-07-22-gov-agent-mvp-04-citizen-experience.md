# Gov-Agent MVP Citizen Experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menghubungkan portal warga ke runtime nyata dan menyediakan perjalanan accessible dari kalimat bebas hingga consent, RAG citation, progressive field collection, review/confirmation, permohonan/keberatan, daftar publik, lookup, Case View, timeline, public document, serta recovery states.

**Architecture:** Route handlers menjadi boundary HTTP/cookie/rate-limit dan hanya memanggil `CitizenRuntimeService`. React controller menyimpan safe view + optimistic UI state, bukan domain state machine. UI dipecah per prompt/stage dan memakai CSS Module dengan semantic Atlassian-inspired tokens agar `app/globals.css` tidak menjadi conflict hotspot.

**Tech Stack:** Next.js 16 App Router/Route Handlers, React 19, TypeScript 6, CSS Modules/Tailwind utilities, Testing Library, MSW-style fetch mocks yang sudah tersedia, Playwright, dan axe-core.

## Global Constraints

- UI mengonsumsi `CitizenTurnResult`; jangan membuat state machine kedua di React.
- Browser tidak dapat memilih institution, agent, version, draft/active target, mapped tool, atau idempotency key.
- NIK dikirim hanya lewat POST JSON ke server; tidak boleh masuk URL/query/localStorage/analytics/error text.
- Capability hanya cookie `HttpOnly`; tidak muncul dalam JSON atau client state.
- Semua official case refresh memanggil adapter; jangan cache status/timeline sebagai source of truth.
- Dokumen harus dicek ulang `visibility: "public"` pada server sebelum redirect/stream.
- Pertahankan focus trap, Escape, dan focus restoration dialog yang sudah ada.
- UI wajib mengikuti `atlassian.design.md`: Inter 400/500, token warna terkunci, cards 20px, fields 3–4px, pill hanya button/chip/badge, hairline elevation, satu primary action per phase.
- Touch target minimum 44px, status tidak dibedakan warna saja, loading mempertahankan context sebelumnya, dan motion menghormati reduced-motion.
- Jangan hapus simulator/tests lama sampai replacement route/component/E2E tests lulus.

---

### Task 1: Expose safe citizen route handlers

**Files:**
- Create: `app/api/gov-agent/session/route.ts`
- Create: `app/api/gov-agent/command/route.ts`
- Create: `app/api/gov-agent/cases/search/route.ts`
- Create: `app/api/gov-agent/cases/open/route.ts`
- Create: `app/api/gov-agent/cases/[caseReference]/route.ts`
- Create: `app/api/gov-agent/uploads/intents/route.ts`
- Create: `app/api/gov-agent/documents/[documentReference]/route.ts`
- Create: `lib/citizen-runtime/http.ts`
- Create: `tests/unit/citizen-routes.test.ts`

**Interfaces:**

```text
POST /api/gov-agent/session
  body: {}
  response 201: CitizenTurnResult
  side effect: Set-Cookie capability; no token in body

POST /api/gov-agent/command
  body: CitizenCommandEnvelope
  response 200: CitizenTurnResult

POST /api/gov-agent/cases/search
  body: PublicCaseSearchInput
  response 200: PublicCasePage; requires a routed active-agent session

POST /api/gov-agent/cases/open
  body: { selectionHandle: string }
  response 201: { platformReference: string; href: string }

GET /api/gov-agent/cases/:opaquePlatformReference
  response 200: PublicCaseView

POST /api/gov-agent/uploads/intents
  body: { purpose: string; fileName: string; mediaType: string; sizeBytes: number; checksumSha256: string }
  response 201: safe adapter upload target; no platform credential

GET /api/gov-agent/documents/:documentReference
  response: short-lived redirect/stream only after adapter returns public visibility; otherwise 404
```

Error map: invalid body 400, missing/expired session for chat/search/open/upload 401, policy denial 403, missing public case/document 404, stale revision 409, expired/tampered selection handle 410, rate limited 429 with `Retry-After`, adapter unavailable 503, unknown mutation 202 with safe runtime view.

Public list/search requires an anonymous session that Concierge has already routed to an active published agent. If the cookie is absent, UI creates a session and routes the user's list/lookup request; server never defaults to PPID or accepts raw institution/agent/version IDs. Opening a selected result validates a short-lived server-issued handle and creates an opaque platform case reference. `GET` Case View may run without the old chat cookie only when that stored reference has `access_mode: public`; non-public modes still require the configured case token/identity/auth/handoff proof. No account is required for PPID's public policy.

- [ ] **Step 1: Tulis route RED tests**

Cover method/body schemas, secure cookie, token absent from JSON, cookie-derived capability, NIK not in logs/location/error, no client scope fields, search denied before routing, short-lived selection-handle validation, sessionless detail only for public mode, status mapping, `Retry-After`, document visibility re-check, and safe error shape without internal details.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/citizen-routes.test.ts
```

- [ ] **Step 3: Implement thin handlers**

`lib/citizen-runtime/http.ts` converts only known domain errors. Unknown error returns correlation ID and generic message; full exception is never returned.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/citizen-routes.test.ts tests/unit/citizen-runtime-service.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add app/api/gov-agent/session/route.ts app/api/gov-agent/command/route.ts app/api/gov-agent/cases/search/route.ts app/api/gov-agent/cases/open/route.ts app/api/gov-agent/cases/'[caseReference]'/route.ts app/api/gov-agent/uploads/intents/route.ts app/api/gov-agent/documents/'[documentReference]'/route.ts lib/citizen-runtime/http.ts tests/unit/citizen-routes.test.ts
git commit -m "feat: expose capability-bound citizen runtime routes"
```

### Task 2: Build citizen controller tanpa simulator

**Files:**
- Create: `components/gov-agent/use-citizen-runtime.ts`
- Create: `components/gov-agent/inline-launcher.tsx`
- Modify: `components/gov-agent.tsx`
- Modify: `components/hero.tsx`
- Modify: `app/page.tsx`
- Create: `tests/components/gov-agent-runtime.test.tsx`

**Interfaces:**

```ts
export type CitizenRuntimeController = {
  view: CitizenTurnResult | null;
  status: "idle" | "starting" | "submitting" | "refreshing" | "error";
  error: string | null;
  start(): Promise<void>;
  dispatch(command: RuntimeCommand): Promise<void>;
  reset(): Promise<void>;
};
```

- [ ] **Step 1: Tulis controller/component RED tests**

Cover lazy session creation on first open/send, serialized commands with latest revision, double-submit prevention, 409 refresh/retry prompt without duplicate mutation, previous view retained while loading, abort on unmount, focus restoration, and no `getSimulatedReply` call.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/components/gov-agent-runtime.test.tsx tests/gov-agent-ui.test.tsx
```

- [ ] **Step 3: Implement hook dan provider**

Keep `GovAgent` responsible for open/close/floating launcher only. Hook performs fetch and stores safe view. `app/page.tsx` remains Server Component; isolate client state below it.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/components/gov-agent-runtime.test.tsx tests/gov-agent-ui.test.tsx tests/home-page.test.tsx
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add components/gov-agent/use-citizen-runtime.ts components/gov-agent/inline-launcher.tsx components/gov-agent.tsx components/hero.tsx app/page.tsx tests/components/gov-agent-runtime.test.tsx
git commit -m "feat: connect portal launcher to citizen runtime"
```

### Task 3: Render routing, active agent, dan handoff consent stages

**Files:**
- Create: `components/gov-agent/conversation-stage.tsx`
- Create: `components/gov-agent/active-agent-header.tsx`
- Create: `components/gov-agent/handoff-consent.tsx`
- Create: `components/gov-agent/runtime-notice.tsx`
- Modify: `components/gov-agent-dialog.tsx`
- Create: `tests/components/gov-agent-handoff.test.tsx`

**Interfaces:**

- `ConversationStage({ view, status, onCommand })` exhaustively renders every prompt/state.
- Active header always shows agent + institution after selection.
- Consent card shows purpose, exact field names, destination, accept primary, decline secondary.

- [ ] **Step 1: Tulis RED stage tests**

Cover free-text send, clarification one question at a time, proposed PPID destination, consent field list, decline returning to discovery, accepted handoff active header, live-region status, and exactly one non-secondary primary action per rendered phase.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/components/gov-agent-handoff.test.tsx
```

- [ ] **Step 3: Implement accessible stage components**

Use heading order and visible labels. Consent denial must not imply data was transferred. Agent and institution remain visible in subsequent stages.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/components/gov-agent-handoff.test.tsx tests/components/gov-agent-runtime.test.tsx
```

- [ ] **Step 5: Commit**

```bash
git add components/gov-agent/conversation-stage.tsx components/gov-agent/active-agent-header.tsx components/gov-agent/handoff-consent.tsx components/gov-agent/runtime-notice.tsx components/gov-agent-dialog.tsx tests/components/gov-agent-handoff.test.tsx
git commit -m "feat: render routing and consent journey"
```

### Task 4: Render RAG citations, progressive fields, review, dan confirmation

**Files:**
- Create: `components/gov-agent/citation-list.tsx`
- Create: `components/gov-agent/progressive-field.tsx`
- Create: `components/gov-agent/review-card.tsx`
- Create: `components/gov-agent/confirmation-card.tsx`
- Modify: `components/gov-agent/conversation-stage.tsx`
- Create: `tests/components/gov-agent-transaction.test.tsx`

**Interfaces:**

- `CitationList` places official source references adjacent to procedural answer.
- `ProgressiveField` renders exact field type/options/constraints with visible label and `aria-describedby` error.
- `ReviewCard` renders structured safe display values and edit buttons.
- `ConfirmationCard` submits only `confirmationId`; no idempotency/tool input.

- [ ] **Step 1: Tulis RED transaction UI tests**

Cover citation links/locations, no-evidence fallback without procedural claim, one field at a time, invalid field inline error while prior values remain, edit returns to correct field, review values, confirmation only after review, pending disabled action, success reference, failure/action-required/unknown text not claiming success.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/components/gov-agent-transaction.test.tsx
```

- [ ] **Step 3: Implement stage components**

Sensitive fields include purpose explanation from policy. Values classified sensitive should be masked in review unless policy explicitly permits safe display.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/components/gov-agent-transaction.test.tsx tests/components/gov-agent-handoff.test.tsx
```

- [ ] **Step 5: Commit**

```bash
git add components/gov-agent/citation-list.tsx components/gov-agent/progressive-field.tsx components/gov-agent/review-card.tsx components/gov-agent/confirmation-card.tsx components/gov-agent/conversation-stage.tsx tests/components/gov-agent-transaction.test.tsx
git commit -m "feat: add grounded progressive transaction stages"
```

### Task 5: Add public list, POST lookup, Case View, dan timeline

**Files:**
- Create: `components/gov-agent/case-search.tsx`
- Create: `components/gov-agent/case-list.tsx`
- Create: `components/gov-agent/case-view.tsx`
- Create: `components/gov-agent/case-timeline.tsx`
- Create: `components/gov-agent/public-documents.tsx`
- Create: `app/case/[caseReference]/page.tsx`
- Create: `tests/components/case-view.test.tsx`
- Create: `tests/components/case-search.test.tsx`

**Interfaces:**

Case View public fields are generic label/value entries already allowlisted server-side. Visual priority:

1. nomor registrasi;
2. status + actor + next action;
3. detail publik;
4. timeline WIB;
5. public documents/tanda bukti.

- [ ] **Step 1: Tulis RED search/list tests**

Cover all/public application/objection list after Concierge routing, cursor next page max 50, exact registration lookup, NIK sent through POST body only, no NIK echo in DOM/URL, result selection → `cases/open` → opaque Case View URL, expired/tampered selection handle, empty state, rate limit, and adapter unavailable.

- [ ] **Step 2: Tulis RED Case View/timeline tests**

Cover fields requested by user: nomor registrasi, tanggal permohonan, nama pemohon, informasi dimohon, tujuan, tanggal pengiriman, waktu layanan, keputusan, keterangan, lampiran, tanda bukti, timeline. Assert WIB, complete/current icon+text, actor/next action, public document links only, refresh preserves previous content during loading.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/components/case-search.test.tsx tests/components/case-view.test.tsx
```

- [ ] **Step 4: Implement components dan page**

`app/case/[caseReference]/page.tsx` accepts opaque platform reference only. It does not put external registration or NIK into route unless registration is already adapter-declared public and explicitly linked from safe view; prefer opaque reference.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/components/case-search.test.tsx tests/components/case-view.test.tsx tests/unit/citizen-routes.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add components/gov-agent/case-search.tsx components/gov-agent/case-list.tsx components/gov-agent/case-view.tsx components/gov-agent/case-timeline.tsx components/gov-agent/public-documents.tsx app/case/'[caseReference]'/page.tsx tests/components/case-search.test.tsx tests/components/case-view.test.tsx
git commit -m "feat: add public case discovery and timeline view"
```

### Task 6: Add objection attachment flow

**Files:**
- Create: `components/gov-agent/attachment-field.tsx`
- Modify: `components/gov-agent/conversation-stage.tsx`
- Create: `tests/components/objection-attachment.test.tsx`

**Interfaces:**

- Browser requests adapter-issued upload intent.
- Direct mode uploads bytes to adapter target and sends opaque completion reference.
- Platform staging mode exists only if published policy and adapter capability explicitly allow it; UI never assumes staging.
- UI shows selected/uploading/uploaded/rejected/acknowledged states with text + icon.

- [ ] **Step 1: Tulis RED attachment tests**

Cover allowed MIME/size shown from adapter policy, reject before upload when known invalid, intent failure, direct upload progress, completion acknowledgment, retry of read/intent only, no automatic mutation retry, cancel, and private document never appearing in Case View.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/components/objection-attachment.test.tsx
```

- [ ] **Step 3: Implement upload flow**

Do not log filename if policy classifies it sensitive. Clear local file reference after acknowledgment/reset. Never put upload token in runtime event or visible error.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/components/objection-attachment.test.tsx tests/components/case-view.test.tsx
```

- [ ] **Step 5: Commit**

```bash
git add components/gov-agent/attachment-field.tsx components/gov-agent/conversation-stage.tsx tests/components/objection-attachment.test.tsx
git commit -m "feat: support adapter-controlled objection attachments"
```

### Task 7: Apply `atlassian.design.md` tokens and accessibility gates

**Files:**
- Create: `components/gov-agent/gov-agent.module.css`
- Modify: `components/gov-agent-dialog.tsx`
- Modify: `components/gov-agent/**/*.tsx`
- Modify: `app/globals.css` only to remove obsolete citizen rules after parity
- Modify: `tests/project-contract.test.ts`
- Create: `tests/components/gov-agent-accessibility.test.tsx`
- Modify: `tests/e2e/gov-agent.spec.ts`

**Token contract:**

```css
.root {
  --ga-canvas: #ffffff;
  --ga-ink: #101214;
  --ga-text-subtle: #505258;
  --ga-text-subtlest: #63666b;
  --ga-heading: #1c2b42;
  --ga-primary: #1868db;
  --ga-primary-hover: #1558bc;
  --ga-hairline: #dddee1;
  --ga-input-border: #b7b9be;
  --ga-selected: #e9f2fe;
  font-family: var(--font-inter), Inter, system-ui, sans-serif;
  color: var(--ga-ink);
  background: var(--ga-canvas);
}
```

Geometry: content card radius 20px, fields 3–4px, buttons/chips/badges pill, avatar circle, hairline cards/no decorative shadow, touch target 44px, max frame 1168px, sibling gap 24px, micro gap 8px.

- [ ] **Step 1: Tulis visual-contract/component RED tests**

Read CSS file and assert exact tokens/radius roles; component tests assert role/label/state rather than brittle class geometry. Assert no card uses pill radius and no status relies on color-only text.

- [ ] **Step 2: Tulis accessibility RED tests**

Cover visible labels, error association, live regions, heading order, dialog trap/Escape/restoration, keyboard-only journey, minimum named controls, previous context during loading, reduced motion, and no horizontal overflow at 320px.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/project-contract.test.ts tests/components/gov-agent-accessibility.test.tsx
```

- [ ] **Step 4: Apply scoped CSS and semantic markup**

Use Inter weight 500 heading and 400 body/labels. Hierarchy mainly via size/spacing. One primary blue action per stage; secondary white with strong hairline. Status always has icon + label + next action.

- [ ] **Step 5: Run component and Playwright accessibility gates**

```bash
npm test -- tests/project-contract.test.ts tests/components/gov-agent-accessibility.test.tsx tests/components/gov-agent-runtime.test.tsx tests/components/case-view.test.tsx
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium
npx playwright test tests/e2e/gov-agent.spec.ts --project=mobile-chromium
```

- [ ] **Step 6: Commit**

```bash
git add components/gov-agent/gov-agent.module.css components/gov-agent-dialog.tsx components/gov-agent/*.tsx app/globals.css tests/project-contract.test.ts tests/components/gov-agent-accessibility.test.tsx tests/e2e/gov-agent.spec.ts
git commit -m "feat: align citizen runtime with Atlassian design principles"
```

### Task 8: Remove simulator setelah replacement parity

**Files:**
- Delete: `lib/gov-agent.ts`
- Modify/Delete: `tests/gov-agent.test.ts` as replaced by runtime tests
- Modify: `tests/gov-agent-ui.test.tsx`
- Modify: `tests/e2e/gov-agent.spec.ts`

- [ ] **Step 1: Prove no production import**

```bash
rg -n "getSimulatedReply|createUserMessage|SERVICE_TOPICS|lib/gov-agent" app components lib tests
```

Expected: only legacy files/tests slated for removal.

- [ ] **Step 2: Remove simulator and migrate remaining useful topic labels to static UI fixture/config**

Topics may remain as prompts, but must dispatch real `message.send` command.

- [ ] **Step 3: Run citizen regression**

```bash
npm test -- tests/home-page.test.tsx tests/gov-agent-ui.test.tsx tests/components/gov-agent-runtime.test.tsx tests/components/gov-agent-handoff.test.tsx tests/components/gov-agent-transaction.test.tsx tests/components/case-search.test.tsx tests/components/case-view.test.tsx tests/components/objection-attachment.test.tsx tests/components/gov-agent-accessibility.test.tsx
npm run typecheck
npm run lint
npm run build
```

- [ ] **Step 4: Commit**

```bash
git add lib/gov-agent.ts tests/gov-agent.test.ts tests/gov-agent-ui.test.tsx tests/e2e/gov-agent.spec.ts
git commit -m "refactor: retire simulated citizen replies"
```
