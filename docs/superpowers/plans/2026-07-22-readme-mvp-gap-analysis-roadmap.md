# Gov-Agent README MVP Gap Closure Roadmap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menutup 16 acceptance criteria MVP `README.md` dengan perjalanan warga yang benar-benar memakai citizen runtime Gov-Agent dan sistem PPID `/home/faishal/ppid` melalui MCP Adapter.

**Architecture:** Pekerjaan dibagi menjadi lima plan berurutan agar kontrak lintas-repository terkunci sebelum runtime atau UI bergantung kepadanya. Sistem PPID tetap menjadi source of truth dan memiliki adapter MCP; Gov-Agent hanya menyimpan state percakapan minimum, menegakkan policy, dan memproyeksikan hasil adapter ke percakapan tanpa membuat Case View platform.

**Tech Stack:** Next.js 16, React 19, TypeScript 6, Zod 4, Supabase Postgres, MCP TypeScript SDK 1.29, FastAPI, Python 3.13, SQLModel/SQLAlchemy, MCP Python SDK 1.28.1, Vitest, Pytest, Testing Library, Playwright, Docker.

## Global Constraints

- Scope dibatasi pada 16 kriteria penerimaan MVP di `README.md`.
- Prioritas dioptimalkan untuk menghasilkan vertical slice warga secepat mungkin.
- Gov-Agent tidak memiliki Case View terstruktur dan tidak menampilkan data proses sebagai halaman platform.
- Case View dan data proses tetap menjadi tanggung jawab sistem PPID.
- AI agent Gov-Agent boleh mengambil data melalui MCP dan menyampaikannya secara percakapan sesuai proyeksi yang diizinkan adapter.
- Sistem PPID tetap menjadi sumber kebenaran untuk tiket, status, timeline, keputusan, dan dokumen.
- Lookup status menerima salah satu nomor tiket atau NIK.
- NIK diteruskan secara transient dan tidak disimpan dalam transcript, prompt tersimpan, runtime state, trace, audit, URL, atau error.
- Hanya data dan dokumen yang diizinkan oleh allowlist adapter yang dapat disampaikan kepada warga.
- MCP Adapter adalah satu-satunya jalur integrasi Gov-Agent ke sistem PPID.
- Mutation selalu memerlukan review, konfirmasi eksplisit, dan idempotency key buatan server.
- Mutation timeout menghasilkan `unknown`, tidak diulang otomatis, dan hanya boleh diikuti reconciliation read.
- Test yang dilewati atau belum dijalankan tidak boleh digunakan untuk menandai acceptance criterion sebagai `passed`.
- Pertahankan perubahan lokal pengguna yang sudah ada di `/home/faishal/gemastik`; jangan memasukkan perubahan auth/config yang tidak terkait ke commit plan ini.

---

## Paket Plan

| Urutan | Plan | Deliverable yang dapat diuji sendiri | AC utama |
| --- | --- | --- | --- |
| 00 | `docs/superpowers/plans/2026-07-22-readme-mvp-gap-analysis-00-baseline-contracts.md` | Baseline PPID yang executable, README selaras, dan manifest kontrak lintas-repo yang identik | Fondasi semua AC |
| 01 | `docs/superpowers/plans/2026-07-22-readme-mvp-gap-analysis-01-ppid-mcp-adapter.md` | Lookup tiket atau NIK pada domain PPID dan MCP Adapter nyata dengan proyeksi aman | AC-09–AC-12, dasar AC-16 |
| 02 | `docs/superpowers/plans/2026-07-22-readme-mvp-gap-analysis-02-conversational-status.md` | Kalimat bebas sampai status PPID nyata dalam dialog, dengan NIK transient | AC-01, AC-02, AC-11–AC-13 |
| 03 | `docs/superpowers/plans/2026-07-22-readme-mvp-gap-analysis-03-information-request.md` | RAG tersitasi, progressive collection, review, confirmation, dan create/reconcile melalui PPID | AC-03–AC-10, AC-12 |
| 04 | `docs/superpowers/plans/2026-07-22-readme-mvp-gap-analysis-04-hardening-acceptance.md` | Isolation, failure/privacy audit, publication gates, keputusan petugas, dan evidence 16 AC | AC-14–AC-16 + regresi |

## Dependency Graph

```text
Plan 00: executable baseline + contract v1
  └─ Plan 01: PPID domain + real MCP status adapter
       └─ Plan 02: Gov-Agent conversational status
            └─ Plan 03: information-request mutation
                 └─ Plan 04: hardening + acceptance evidence
```

Tidak ada track yang aman dikerjakan paralel sebelum Plan 00 mengunci nama tool, input/output schema, error taxonomy, dan perintah test kedua repository. Di dalam Plan 01–03, test PPID dan test Gov-Agent boleh ditulis paralel hanya setelah interface pada task pertama plan tersebut sudah di-commit.

## File Ownership

- `/home/faishal/ppid/backend/app/services/permohonan.py`: satu-satunya domain service untuk validasi, lookup, dan pembuatan permohonan; REST dan MCP wajib memanggil service ini.
- `/home/faishal/ppid/backend/app/mcp/**`: transport, auth, rate limit, dan proyeksi MCP; tidak boleh menduplikasi aturan bisnis.
- `/home/faishal/gemastik/lib/integrations/ppid/contracts.ts`: parser output adapter yang identik dengan manifest v1; tidak diimpor dari UI.
- `/home/faishal/gemastik/lib/runtime/**`: state machine dan orchestrator domain-agnostic; tidak mengimpor React, Next route primitives, Supabase client, atau file `/home/faishal/ppid`.
- `/home/faishal/gemastik/lib/citizen-runtime/**`: binding server-only dari runtime ports ke Supabase, RAG, dan MCP registry.
- `/home/faishal/gemastik/components/gov-agent/**`: render `CitizenTurnResult` dan menyimpan nilai sensitif hanya di memory React; tidak membuat state machine bisnis kedua.
- `/home/faishal/gemastik/docs/quality/gov-agent-mvp-acceptance.md`: status evidence aktual; hanya Plan 04 yang mengubah status final.

## Interface Lock

Nama capability tidak boleh berubah antar-plan:

```text
ppid.lookup_status
ppid.validate_information_request
ppid.create_information_request
ppid.reconcile_information_request
```

Semua tool mengembalikan envelope yang sama:

```ts
export type PpidToolEnvelope<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: "INVALID_INPUT" | "RATE_LIMITED" | "POLICY_DENIED" |
          "IDEMPOTENCY_CONFLICT" | "TEMPORARY_FAILURE";
        message: string;
        retryable: boolean;
      };
    };
```

`unknown` bukan output adapter. Status tersebut hanya dibuat oleh MCP client ketika mutation sudah mungkin terkirim tetapi respons final tidak diterima.

## Integration Gates

- [ ] **G0 — Baseline:** PPID backend test container, PPID frontend lint/build, dan `npm run verify` Gov-Agent lulus pada commit masing-masing.
- [ ] **G1 — Contract:** kedua salinan `contracts/ppid-mcp-v1.json` identik byte-for-byte setelah canonical formatting; README tidak lagi menjanjikan Case View Gov-Agent atau reference adapter sebagai evidence MVP.
- [ ] **G2 — PPID status:** adapter nyata ditemukan oleh MCP client Gov-Agent; lookup tiket menghasilkan maksimum satu item, lookup NIK maksimum sepuluh, dan tidak ada output berisi NIK.
- [ ] **G3 — Citizen status:** kalimat bebas merutekan ke PPID, memilih skill status, meminta satu identifier sensitif, dan menampilkan data PPID nyata tanpa persistence identifier.
- [ ] **G4 — Mutation:** permohonan hanya dibuat setelah review dan confirmation; duplicate confirmation dengan idempotency key sama tidak membuat record kedua; timeout menjalankan read reconciliation.
- [ ] **G5 — Acceptance:** test lokal, hosted Supabase, adapter credentialed, serta E2E lintas-repo dilaporkan terpisah dan traceability matrix sesuai hasil aktual pada satu pasangan commit SHA.

## Stop-the-Line Conditions

- Hentikan slice bila response atau log mana pun memuat NIK, credential, raw document, transcript, prompt penuh, atau raw tool input/output.
- Hentikan mutation bila adapter output tidak lolos schema/allowlist, status MCP `unknown`, atau data PPID tidak konsisten; jangan tampilkan keberhasilan.
- Hentikan integrasi bila Gov-Agent memanggil REST/database PPID langsung, atau PPID adapter membuat salinan database operasional baru.
- Hentikan update traceability bila test yang dirujuk skipped, hanya diperiksa keberadaannya, atau dijalankan terhadap reference adapter lama.
- Hentikan release bila capability admin untuk approve/reject muncul pada MCP discovery warga.

## Completion Checklist

- [ ] Seluruh task Plan 00–04 telah di-commit dalam urutan dependency.
- [ ] Gov-Agent simulator tidak lagi dipakai oleh perjalanan PPID.
- [ ] Tidak ada route Case View baru di Gov-Agent; fallback menunjuk `/cek-status` milik PPID.
- [ ] Tiket, status, keputusan, dan dokumen tetap berasal dari sistem PPID.
- [ ] NIK tidak ditemukan pada database/runtime state/log/trace/audit/URL/error Gov-Agent.
- [ ] Seluruh 16 AC memiliki owner, test ID, command, commit SHA, hasil, dan gate environment.
