# Routing Gov-Agent — verifikasi final 15 Desember 2026

Kandidat dibangun di atas revisi acuan `db1ddcc` dengan perubahan kerja pada
paket routing, kontrak MCP, katalog publik, retrieval, formulir dan kontrak
web/API. Model: `gemma4:26b`, embedding `bge-m3`, default anggaran bersama
3 putaran / 5 space / 16 retrieval / 8 langkah SDK. Bukti knowledge lengkap ada
di [`knowledge/`](knowledge/) (salinan `docs/evidence/knowledge/pilot-2026-12-15-routing/series-final`).

## Ringkasan hasil

| Pemeriksaan | Hasil | Bukti |
| --- | --- | --- |
| Kontrak MCP mentah (`tools/list`) | 60 tool, 0 kelas hilang, 0 `unknown`, 0 role hilang | `contract-audit.json` |
| Matriks percakapan API R01–R14 | 14/14 lulus | `api.json` |
| Browser R01/R14 | 2/2 lulus | `browser.json` |
| `npm run verify` | lulus: lint, typecheck, format, python, sql, docker, seluruh test workspace, build 16 image compose, `verify:compose` | `verify.log` |
| `test:resilience` | 8/8 lulus | `resilience.log` |
| `test:browser-read-app` | 5/5 lulus | `browser-read-app.log` |
| `test:browser-status-handoff` | 3/3 lulus | `browser-status-handoff.log` |
| `acceptance-browser-formulir-ppid.mjs` | 11/11 lulus | `formulir-ppid.log` |
| `test:acceptance-12` | 14/14 lulus (PPID 5/5, Dukcapil 4/4, DPMPTSP 5/5) | `acceptance-12.log` |
| Kontrol kosong knowledge | 12/12 tanpa sitasi, error, atau pelanggaran isolasi | `knowledge/results-empty.json`, `knowledge/summary-empty.json` |
| Benchmark knowledge 36 percakapan | 36/36 lulus; 0 technical error; 36/36 isolation & provenance; claim/document coverage 1; citation precision 1; parity teks & sitasi 36/36 | `knowledge/results-federated_multihop.json`, `knowledge/evaluations-full.json`, `knowledge/evaluation-full.json` |
| FIVE API | 3/3 lulus, masing-masing 5 sitasi fixture `P1,D1,M1,I2,N1` | `knowledge/five-source.json` |
| Harness terkendali | 12/12 evaluasi lulus; 3/3 FIVE harness (5 sumber, 1 putaran, 0 planner); Q07/Q08 mengikuti `M2 -> D2 -> P2`; 15/15 berhenti `evidence_enough`, 0 failure/fallback | `knowledge/controlled-release.json`, `knowledge/evaluation-controlled.json` |
| Pemeriksaan klaim manual | seluruh 5 temuan multi-sitasi penuh dan 6 harness ditinjau sah; tidak ada klaim tanpa sumber | `manual-claim-review.md` |
| Pembersihan lingkungan uji | 11 sumber/revisi, 17 generasi, 4 space/instansi sintetis, 908 percakapan, 22 objek storage, 34 kunci workspace LightRAG, 11 direktori workspace, 3 container MCP sementara, adapter uji dan tunnel uji dihapus; layanan inti sehat | `cleanup.json` |

Catatan kegagalan yang dipertahankan: percobaan pertama prompt (satu
`knowledge_search` per kebutuhan) menghasilkan 25/36 pada
`docs/evidence/knowledge/pilot-2026-12-15-routing/series-final-attempt1-failed/`;
perbaikan instruksi menjadi satu pertanyaan lengkap per giliran dan perakitan
klaim tervalidasi menghasilkan 36/36 pada seri final.

## Langkah agent dan biaya retrieval

- Percakapan penuh: 48 tool-start event agent pada 36 giliran (rata-rata 1,33).
  Biaya retrieval internal dicatat terpisah: 73 retrieval call, 6 planner call,
  21 rerank, 33 synthesis untuk 33 log retrieval (Q10/Q11 abstain tanpa sitasi).
- FIVE API: 15 retrieval call internal, 3 putaran, 0 planner, 0 failure.
- Harness: 42 retrieval call, 0 planner, 29 rerank, 15 synthesis, 24 putaran.

## Perbandingan latensi

| Kasus API | Baseline `db1ddcc` total (ms) | Final total (ms) |
| --- | ---: | ---: |
| R01 | 76242 | 13611 |
| R02 | 5454 | 16746 |
| R03 | 83 | 6909 |
| R05 | 7413 | 34672 |
| R10 | 4769 | 14665 |
| R14 | 4254 | 14016 |

Knowledge 36 giliran: p50 total 7588 ms, p95 31915 ms (seri i: 2080 ms /
18750 ms). Kenaikan berasal dari langkah agent baru dan panggilan knowledge pada
giliran yang sebelumnya tidak memanggil tool; ini risiko latensi yang perlu
dipantau. Persentil memakai peringkat terdekat atas 36 giliran; rincian ada di
`knowledge/diagnostics-summary.json`.

Token jawaban tetap dibuffer sampai validasi selesai sehingga waktu token
pertama sama dengan waktu jawaban akhir; event pertama yang tercatat adalah
event sesi/tool.

## Keputusan rilis

**Siap rilis** untuk kombinasi kode working tree di atas `db1ddcc`, migrasi
`0020`/`0021`, API, worker, web, serta kode adapter di `systems/ai-plane/app`
yang diuji. Semua gerbang wajib lulus: unit/integrasi dan `npm run verify`,
kontrak MCP 60 tool, matriks R01–R14 API/browser, resilience, browser read/status
handoff, formulir PPID, acceptance-12 14/14, benchmark knowledge 36/36, FIVE API
3/3, harness 12/12 beserta FIVE harness 3/3, kontrol kosong 12/12, dukungan
klaim, kesamaan stream/riwayat, dan pembersihan bukti lingkungan uji.

Catatan rilis: image adapter AI Plane harus dibangun dengan kode
`systems/ai-plane/app` yang diverifikasi (image dasar lama tidak memuat modul
`knowledge`); ini bukan mode transisi dan tidak ada router ganda atau fallback
regex. Tidak ada deployment produksi yang dijalankan. Fixture, akun sesi uji,
binding, dokumen sintetis, objek storage, dan indeks uji sudah dihapus dari
lingkungan uji serta tidak dimasukkan ke artefak rilis.
