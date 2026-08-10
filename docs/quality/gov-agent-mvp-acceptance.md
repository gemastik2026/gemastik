# Gov-Agent MVP Acceptance Matrix

| ID | Criterion | Owner | Test IDs | Required gates | Status |
| --- | --- | --- | --- | --- | --- |
| AC-01 | Kalimat bebas dirutekan ke PPID Agent | Gov-Agent runtime | `RT-ROUTE-01`, `E2E-PPID-01` | `gov_local,hosted,adapter,e2e` | not_run |
| AC-02 | PPID Agent memilih skill yang tepat | Gov-Agent runtime | `RT-SKILL-01`, `E2E-PPID-01` | `gov_local,hosted,e2e` | not_run |
| AC-03 | Jawaban prosedural menggunakan RAG PPID | Gov-Agent retrieval | `RT-RAG-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-04 | Jawaban prosedural menampilkan sumber | Gov-Agent projection | `RT-CITATION-01`, `UI-CITATION-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-05 | Runtime tidak membuat klaim tanpa evidence | Gov-Agent runtime | `RT-RAG-02`, `E2E-NO-EVIDENCE-01` | `gov_local,hosted,worker,e2e` | not_run |
| AC-06 | Knowledge instansi lain tidak bocor | Gov-Agent retrieval | `SEC-RAG-01` | `gov_local,hosted` | not_run |
| AC-07 | Data dikumpulkan dan divalidasi bertahap | Gov-Agent runtime/UI | `RT-FIELD-01`, `UI-FIELD-01` | `gov_local,e2e` | not_run |
| AC-08 | Validasi MCP dan satu consent pada review ringkasan mendahului pengajuan | Gov-Agent runtime/UI | `RT-CONFIRM-01`, `UI-CONFIRM-01` | `gov_local,e2e` | not_run |
| AC-09 | Permohonan dibuat melalui MCP sistem PPID nyata | PPID adapter | `MCP-CREATE-01`, `INT-CREATE-01` | `ppid_local,adapter,e2e` | not_run |
| AC-10 | Nomor permohonan berasal dari respons PPID | Cross-repository | `INT-TICKET-01`, `E2E-PPID-02` | `ppid_local,adapter,e2e` | not_run |
| AC-11 | Status terbaru diambil melalui MCP | Cross-repository | `MCP-STATUS-01`, `INT-STATUS-01`, `E2E-PPID-01` | `ppid_local,adapter,e2e` | not_run |
| AC-12 | Kegagalan tidak diproyeksikan sebagai sukses | Gov-Agent runtime | `RT-FAILURE-01`, `MCP-FAILURE-01` | `gov_local,adapter,e2e` | not_run |
| AC-13 | Konteks agent lain hanya dibuka setelah consent | Gov-Agent runtime | `RT-CONSENT-01`, `DB-HANDOFF-01` | `gov_local,hosted,e2e` | not_run |
| AC-14 | Admin PPID tidak dapat mengubah tenant lain | Gov-Agent access control | `SEC-TENANT-01` | `gov_local,hosted,advisors` | not_run |
| AC-15 | Test, publish, rollback, dan reindex terbukti | Gov-Agent control plane | `MGMT-LIFECYCLE-01`, `ACC-GATE-01` | `gov_local,hosted,ollama,worker,e2e,advisors` | not_run |
| AC-16 | Keputusan administratif tetap milik petugas | PPID officer boundary | `MCP-CAPABILITY-01`, `PPID-OFFICER-01` | `ppid_local,adapter,e2e` | not_run |

| AC-17 | Lampiran sesi lain tidak dapat diakses | Gov-Agent isolation | `SEC-ISO-01`, `SEC-OBS-01` | `gov_local,hosted` | not_run |
| AC-18 | Data lampiran tidak bocor ke observabilitas | Gov-Agent observability | `SEC-OBS-02` | `gov_local,hosted` | not_run |
| AC-19 | Semua format lampiran didukung dan terdeteksi | Gov-Agent attachment | `SEC-OBS-03`, `RT-ATTACH-01` | `gov_local,hosted` | not_run |
| AC-20 | Lampiran kedaluwarsa dibersihkan otomatis | Gov-Agent cleanup | `SEC-ISO-02`, `PURGE-01` | `gov_local,hosted,worker` | not_run |
| AC-21 | Review summary prompt menampilkan operasi dan versi review | Gov-Agent runtime/UI | `RT-CONFIRM-02`, `UI-CONFIRM-02`, `E2E-CONFIRM-01` | `gov_local,e2e` | not_run |
| AC-22 | Consent review summary menyertakan operasi dan versi review | Gov-Agent runtime | `RT-CONFIRM-03`, `INT-CONFIRM-01` | `gov_local` | not_run |
| AC-23 | Mutasi ditangani server-side tanpa browser message | Gov-Agent runtime | `RT-MUTATION-01`, `RT-MUTATION-02` | `gov_local,hosted` | not_run |
| AC-24 | MCP dispatcher dipanggil dengan pinned version | PPID adapter | `RT-DISPATCH-01`, `INT-DISPATCH-01` | `ppid_local,adapter` | not_run |
| AC-25 | Submitted links tercatat pada sukses, handoff pada unknown | Cross-repository | `RT-DISPATCH-02`, `INT-DISPATCH-02` | `ppid_local,adapter` | not_run |
| AC-26 | Dokumen non-PPID ditangani tanpa conditional PPID | Gov-Agent runtime | `RT-GENERIC-01`, `INT-GENERIC-01` | `gov_local` | not_run |

## Failure Mode Specification

The following failure behaviors are implemented and verified by the PPID MCP
plane separation:

| Condition | Behavior | Acceptance link |
|---|---|---|
| PPID stack stops | Platform `/api/health` remains live | AC-12 |
| PPID MCP unhealthy | Citizen-facing response: service temporarily unavailable | AC-12 |
| Single PPID failure | Other institutions and agents continue operating | AC-06 |
| PPID returns | Health and discovery recover without restarting Platform | AC-12 |
| Unknown mutation | Reconciled; never automatically resubmitted | AC-12 |
| PPID unavailability | Does not mean record/request does not exist | AC-12 |

## Increment 1 Gate

The Increment 1 gate verifies a usable chat lifecycle: ask a question from the hero, receive an evidence-bounded answer, persist the conversation across page reload, and continue the thread.

### Verification commands

```bash
# 1. Typecheck and unit tests
cd systems/platform/web
npx tsc --noEmit
npx vitest run

# 2. E2E gate (requires running dev server at http://localhost:3000)
npm run test:e2e -- tests/e2e/gov-agent.spec.ts
```

### Gate acceptance criteria

| Journey | Test name | Covers |
| --- | --- | --- |
| Desktop dialog, trigger, topic, composer | `desktop Gov-Agent journey and floating trigger` | AC-01, AC-02, AC-07, AC-08 |
| Conversation resume across reload | `desktop Gov-Agent conversation resume across page reload` | AC-03, AC-05, AC-13 |
| Evidence boundary (no claim without source) | `desktop Gov-Agent conversation resume across page reload` | AC-05 |
| Accessibility | `desktop Gov-Agent dialog has no critical or serious axe violations` | WCAG |
| New conversation | `desktop Gov-Agent new conversation clears messages` | UX |
| Keyboard navigation | `desktop Gov-Agent keyboard navigation` | WCAG |
| Version conflict recovery | `desktop Gov-Agent version conflict with two pages` | AC-12 |
| Retry on network error | `desktop Gov-Agent retry on one-shot network disconnect` | AC-12 |
| Short laptop resume | `short laptop conversation resume` | Responsive |
| Mobile resume | `mobile conversation resume` | Responsive |
| Short laptop initial overlay | `short laptop shows the complete initial overlay without scrolling` | Responsive |
| Mobile initial overlay | `mobile layout stays inside the viewport` | Responsive |

### Environment

Tests require a running dev server on `http://localhost:3000` and:
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_TEST_PROJECT_REF` for the gov-agent backend
- Ollama or configured LLM for agent responses
- If backend credentials are unavailable, set `RUN_PLATFORM_E2E=true` and supply the env vars, or integration-only tests will skip
