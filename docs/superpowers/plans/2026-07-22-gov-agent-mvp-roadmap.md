# Gov-Agent MVP End-to-End Implementation Roadmap

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menyelesaikan MVP Gov-Agent PPID berdasarkan 16 kriteria penerimaan `README.md`, dengan runtime warga anonim, RAG tersitasi, transaksi dan status melalui MCP Adapter, Case View publik, consent, audit minimum, serta publication dan rollback federatif.

**Architecture:** Pertahankan modular monolith Next.js dan control plane yang sudah ada, lalu ekstrak shared runtime core yang domain-agnostic dari sandbox. Citizen runtime hanya memuat snapshot aktif melalui server-side ports; data kasus resmi tetap berada pada PPID reference adapter; data sesi minimum berada pada schema Supabase `private`; dan setiap instansi mendeklarasikan resource, skenario, serta access policy sendiri.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Tailwind CSS 4, shadcn/ui, Supabase Auth/Postgres/Storage/pgvector, Ollama, MCP TypeScript SDK v1, Vitest, Testing Library, Playwright, dan Node.js 22.

## Global Constraints

- Gunakan `docs/superpowers/specs/2026-07-22-gov-agent-mvp-end-to-end-design.md` sebagai spesifikasi normatif.
- Gunakan `README.md` bagian `Kriteria Penerimaan MVP` sebagai definition of done produk.
- UI warga dan control plane wajib mengikuti token, shape, hierarchy, dan accessibility pada `atlassian.design.md`.
- Platform bersifat federatif: readiness hanya menguji invariant teknis dan requirement yang dideklarasikan instansi.
- Jangan hard-code jumlah/nama tiga skill PPID, SOP, field bisnis, status domain, atau kelayakan administratif ke publication engine atau shared runtime.
- Tiga skill PPID hanya fixture penerimaan untuk reference adapter dan konfigurasi development.
- Warga tidak memiliki akun. Browser hanya memegang opaque capability dalam cookie `HttpOnly`, `Secure`, `SameSite=Lax`.
- Pada platform, NIK hanya transient lookup key: jangan simpan atau tampilkan pada projection, transcript, trace, event, audit, URL, atau analytics. Adapter sebagai source of truth boleh menyimpan association internal sesuai kebijakan instansi agar exact lookup berfungsi, tetapi tidak boleh mengembalikannya.
- Data resmi kasus, nomor registrasi, status, keputusan, timeline, dan dokumen selalu berasal dari MCP Adapter.
- Hanya dokumen dengan `visibility: "public"` dari adapter yang boleh tampil.
- Mutation membutuhkan review, konfirmasi eksplisit, idempotency key, serta hasil yang tidak ambigu. Timeout/unknown tidak boleh ditampilkan sebagai sukses.
- Runtime warga hanya memakai active version; sandbox tetap dapat memakai draft atau active version.
- Pertahankan kompatibilitas baca Snapshot v1 saat menambahkan Snapshot v2.
- Schema runtime berada pada schema Postgres `private`, tidak diekspos di Supabase Data API, dan tidak diberi grant kepada `anon`/`authenticated`.
- Setiap feature atau bugfix mengikuti TDD: test gagal terlebih dahulu, implementasi minimum, lalu refactor.
- Jangan menganggap suite credentialed lulus ketika di-skip. Catat sebagai gate yang belum dijalankan.
- Jangan menyentuh atau stage file pengguna `Tanda_Terima_PI-20251218-D1ITGU.pdf*`.
- Satu worker saja boleh mengubah shared contract, generated database types, package manifest, atau integration join files pada satu waktu.

---

## Paket Plan

| Urutan | Plan | Hasil yang dapat diverifikasi | Dependensi |
| --- | --- | --- | --- |
| 0 | [`2026-07-22-gov-agent-mvp-00-baseline-contracts.md`](./2026-07-22-gov-agent-mvp-00-baseline-contracts.md) | Baseline hijau, Snapshot v2 dan kontrak bersama terkunci, traceability matrix tersedia | Tidak ada |
| 1A | [`2026-07-22-gov-agent-mvp-01-runtime-data-security.md`](./2026-07-22-gov-agent-mvp-01-runtime-data-security.md) | Private runtime store, capability, consent, retention, dan runtime event aman | Plan 00 |
| 1B | [`2026-07-22-gov-agent-mvp-02-ppid-reference-adapter.md`](./2026-07-22-gov-agent-mvp-02-ppid-reference-adapter.md) | Reference adapter mendukung permohonan, keberatan, daftar, lookup, timeline, dokumen, idempotency | Plan 00 |
| 1C | [`2026-07-22-gov-agent-mvp-03-shared-runtime-core.md`](./2026-07-22-gov-agent-mvp-03-shared-runtime-core.md) | State machine, policy, RAG, tool execution, reconciliation, sandbox/citizen ports | Plan 00 |
| 2 | [`2026-07-22-gov-agent-mvp-04-citizen-experience.md`](./2026-07-22-gov-agent-mvp-04-citizen-experience.md) | Percakapan nyata, consent, progressive form, review, Case View dan timeline | Contract UI Plan 00; mock ports, lalu join 1A–1C |
| 3 | [`2026-07-22-gov-agent-mvp-05-federated-readiness-operations.md`](./2026-07-22-gov-agent-mvp-05-federated-readiness-operations.md) | Readiness generik, warning acknowledgment, rollback compatibility, kill switch, runtime operations | 1A–1C |
| 4 | [`2026-07-22-gov-agent-mvp-06-acceptance-verification.md`](./2026-07-22-gov-agent-mvp-06-acceptance-verification.md) | Semua 16 acceptance criteria dan gate keamanan/performa terbukti | 1A–3 |

## Dependency Graph dan Jalur Kritis

```mermaid
flowchart LR
    P0[Plan 00: baseline + contracts] --> A[1A: data & security]
    P0 --> B[1B: PPID adapter]
    P0 --> C[1C: shared runtime]
    P0 --> D[2: citizen UI dengan mock ports]
    A --> J[Integration join]
    B --> J
    C --> J
    D --> J
    J --> O[3: readiness & operations]
    J --> V[Vertical-slice E2E]
    O --> F[4: final verification]
    V --> F
```

Jalur kritis adalah `Plan 00 → shared runtime core → integration join → citizen vertical slices → final verification`. Data/security dan PPID adapter harus dimulai segera setelah kontrak dikunci agar tidak menahan join.

## Urutan Eksekusi dan Paralelisasi

### Wave 0 — Baseline tunggal

- [ ] Satu worker menjalankan seluruh Plan 00.
- [ ] Jangan mulai feature branch sebelum `npm run verify` hijau dua kali berurutan.
- [ ] Bekukan export publik contract melalui test; perubahan berikutnya harus backward-compatible atau dikoordinasikan.

### Wave 1 — Tiga track paralel

Setelah commit kontrak Plan 00:

- [ ] Worker A menjalankan Plan 01 dan memiliki `supabase/migrations/*runtime*`, `lib/runtime/persistence.ts`, `lib/runtime/crypto.ts`, dan test integrasinya.
- [ ] Worker B menjalankan Plan 02 dan memiliki `adapters/ppid/**` serta `tests/contract/ppid-adapter.test.ts`.
- [ ] Worker C menjalankan Plan 03 dan memiliki `lib/runtime/**` selain persistence/crypto, plus adaptasi `lib/sandbox/**`.
- [ ] Koordinator menjaga `lib/agents/{types,schema,snapshot}.ts`, `lib/supabase/database.types.ts`, `package*.json`, dan file kontrak bersama.

Setiap track harus mengirim commit kecil yang lulus focused tests. Jangan menggabungkan perubahan kontrak diam-diam di dalam track.

### Wave 2 — UI paralel dengan mock port

Saat satu slot tersedia:

- [ ] Mulai Plan 04 memakai fixture `tests/fixtures/citizen-runtime.ts` yang mengimplementasikan public interface persis dari Plan 00.
- [ ] Batasi kepemilikan ke `app/api/citizen/**`, `app/case/**`, `components/citizen/**`, `components/gov-agent*.tsx`, dan CSS citizen.
- [ ] Jangan membuat ulang state machine di React; UI merender `CitizenTurnResult` dari runtime.

### Wave 3 — Integration join terurut

Koordinator menggabungkan satu track per waktu:

- [ ] Join 1A + 1C: production citizen persistence port dan capability validation.
- [ ] Join 1B + 1C: mapped PPID tools, result schema, idempotency, dan reconciliation.
- [ ] Join Plan 04: route handlers/server actions ke production citizen service.
- [ ] Jalankan focused tests setelah setiap join dan full local gate setelah ketiganya.

### Wave 4 — Vertical slices

Implementasi dan verifikasi berdasarkan nilai pengguna, bukan layer:

1. free-text → routing/clarification → consent → PPID handoff;
2. pertanyaan prosedural → scoped RAG → citation/no-evidence fallback;
3. permohonan → progressive fields → review/edit → confirmation → reference adapter → nomor registrasi;
4. daftar/lookup → Case View → live status/timeline/public documents;
5. keberatan → eligibility → upload intent → review/confirmation → nomor keberatan;
6. timeout/unknown → reconciliation atau human handoff.

Setiap slice harus lulus unit, component, contract, dan minimal satu Playwright journey sebelum slice berikutnya dianggap selesai.

### Wave 5 — Control plane dan operasi

- [ ] Jalankan Plan 05 setelah join contracts stabil.
- [ ] Readiness, rollback, kill switch, dan runtime event explorer dapat dikerjakan paralel pada file eksklusif, tetapi publication transaction menjadi join point tunggal.
- [ ] Buktikan dengan test bahwa agent non-PPID dapat publish tanpa memiliki tiga skill PPID selama technical readiness-nya lulus.

### Wave 6 — Acceptance dan release candidate

- [ ] Jalankan Plan 06.
- [ ] Lakukan dua full local gate berurutan.
- [ ] Jalankan hosted, credentialed, security advisor, dan performance advisor gate secara eksplisit.
- [ ] Buat evidence matrix yang menautkan setiap README criterion ke test dan output run.

## Shared-File Ownership

| File/area | Pemilik | Aturan merge |
| --- | --- | --- |
| `lib/agents/types.ts`, `schema.ts`, `snapshot.ts` | Koordinator kontrak | Hanya lewat commit contract atau compatibility |
| `lib/runtime/types.ts`, `commands.ts`, `ports.ts` | Koordinator kontrak hingga Wave 1 selesai | Track mengusulkan perubahan lewat test/interface review |
| `lib/supabase/database.types.ts` | Koordinator data | Generate sekali setelah seluruh migration Wave 1/5 |
| `package.json`, `package-lock.json` | Koordinator | Tidak diubah paralel |
| `supabase/migrations/*runtime*` | Data & Security | Migration immutable setelah masuk branch utama |
| `adapters/ppid/**` | PPID Adapter | Tidak mengimpor Next.js/Supabase runtime |
| `lib/runtime/**` orchestration | Runtime Core | Tidak mengimpor React atau PPID-specific type |
| `components/citizen/**`, `app/api/citizen/**`, `app/case/**` | Citizen UI | Hanya konsumsi public runtime contract |
| `lib/publication/**` | Readiness/Operations | Tidak menambahkan PPID-specific check |
| `tests/e2e/**`, evidence matrix | Quality/koordinator | Masuk setelah vertical slice stabil |

## Integration Gates

### Gate G0 — Baseline

```bash
npm run verify
npm run verify
```

Expected: keduanya exit `0`; tidak ada flaky retry; seed config tidak menunjuk file hilang.

### Gate G1 — Contract lock

```bash
npm test -- tests/unit/agent-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/runtime-contract.test.ts tests/unit/access-policy.test.ts
npm run typecheck
```

Expected: Snapshot v1 dibaca, v2 tervalidasi, unknown policy menjadi `staff_handoff`, dan tidak ada PPID hard-code di shared contract.

### Gate G2 — Parallel foundations

```bash
npm test -- tests/unit/runtime-*.test.ts tests/unit/ppid-*.test.ts
npm run test:integration -- tests/integration/runtime-data-security.test.ts
npm test -- tests/contract/ppid-adapter.test.ts tests/contract/sandbox-citizen-runtime-parity.test.ts
```

Skip karena environment bukan bukti lulus; catat gate credentialed sebagai `NOT RUN` sampai environment tersedia.

### Gate G3 — Integration join

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

### Gate G4 — Release candidate

```bash
npm run verify
npm run test:integration
npm run test:e2e
```

Lalu jalankan contract Ollama, knowledge worker, PPID adapter, Supabase security advisor, dan Supabase performance advisor sesuai runbook Plan 06.

## Stop-the-Line Conditions

Hentikan join dan perbaiki akar masalah bila salah satu terjadi:

- Snapshot v1 tidak lagi bisa dibaca.
- Shared runtime mengimpor kode PPID-specific atau React.
- Citizen endpoint dapat memilih draft/version dari input browser.
- Browser mendapat Supabase service secret atau akses langsung ke private runtime table.
- NIK muncul pada URL, response projection, trace, runtime event, atau audit.
- MCP mutation berjalan sebelum konfirmasi atau tanpa idempotency key.
- Timeout/unknown dirender sebagai berhasil.
- Dokumen tanpa `visibility: "public"` dirender atau diproxy.
- Publication engine mewajibkan tiga skill PPID atau business rule instansi.
- Test hosted/contract di-skip tetapi hasil release diberi status hijau.

## Completion Checklist

- [ ] Semua plan turunan selesai dan checkbox terbarui.
- [ ] Semua 16 README acceptance criteria memiliki test otomatis yang lulus.
- [ ] PPID fixture membuktikan tiga skill tanpa menjadi invariant platform.
- [ ] Readiness hanya technical/federated dan warning tidak memblokir publish.
- [ ] Public list, lookup registration/NIK, Case View, timeline, dan public attachments berasal dari adapter.
- [ ] Data pribadi mengikuti capability, sanitasi, dan retention contract.
- [ ] UI desktop/mobile mengikuti `atlassian.design.md` dan lulus axe/keyboard journey.
- [ ] Local, hosted integration, contract, E2E, security advisor, dan performance advisor gates tercatat lulus.
- [ ] Petugas tetap menjadi pengambil keputusan administratif.
