# Verifikasi B + D ulang — 14 Desember 2026 (seri `e`)

**Tujuan** · Menutup celah gerbang rilis: kontrol kosong sebelum pemuatan, lima sumber, Q01–Q03 satu putaran, dan Q07–Q08 dengan router tes yang hanya memilih DPMPTSP, seluruhnya dengan diagnostik per percobaan.

**Status** · **Gerbang rilis belum terpenuhi.** Kontrol kosong, lima sumber, dan Q01–Q03 lulus. Rantai Q08 tidak konsisten: 1/3 pada rute terkendali dan 2/3 pada percakapan penuh.

## Lingkungan

| Komponen | Nilai |
| --- | --- |
| Kode | commit `aa0ac8b`, perubahan kerja `fce578a5…78c2b` |
| Platform API/worker | build `nest build`, port 4100, satu endpoint B + D |
| AI Plane | image rilis `ea3dc21…` + kode `app/` saat ini |
| Database Platform | PostgreSQL 17 `pgvector`, database baru |
| Indeks LightRAG | PostgreSQL 16 + Apache AGE, database baru |
| Penyimpanan | SeaweedFS 3.80, bucket baru |
| Model | `gemma4:26b`, embedding `bge-m3`, reranker `BAAI/bge-reranker-v2-m3` |
| Dataset | `pilot-v1`, SHA-256 `bc8b1665…e28279` |
| Evaluator | `knowledge-evaluator-v2` |

Konfigurasi: `MAX_ROUNDS=3`, `MAX_SPACES=5`, `MAX_CALLS=16`, retrieval concurrency 2, AI Plane concurrency 2, topK 10, rerank 8, context 18, deadline 120 dtk, synthesis reserve 30 dtk. Tidak ada variabel pemilih mode.

## Kontrol kosong (sebelum pemuatan)

| Ukuran | Nilai |
| --- | ---: |
| Sampel | 12 |
| Tanpa sitasi | 12 |
| Penanda terlarang | 0 |
| Error teknis | 0 |
| Respons berhasil | 12/12 |
| Kepatuhan isolasi | 12/12 |

## Lima sumber

Runner live: **3/3 lulus**, setiap percobaan menyitir `P1, D1, M1, I2, N1` (ditambah sumber pendukung). Diagnostik langsung pada build yang sama:

```text
five-source/FIVE/1: fixtures=D1,D2,M1,M2,I2,I1,P1,P2,N1 rounds=1 planner=0 spaces=5 stop=evidence_enough
```

## Q01–Q03 satu putaran

```text
simple/Q01/1: fixtures=P1 rounds=1 planner=0 spaces=1 stop=evidence_enough
simple/Q02/1: fixtures=D1,D2 rounds=1 planner=0 spaces=1 stop=evidence_enough
simple/Q03/1: fixtures=I1 rounds=1 planner=0 spaces=1 stop=evidence_enough
```

Tidak ada panggilan perencana pada ketiganya.

## Q07–Q08 rute terkendali (router tes hanya DPMPTSP)

| Percobaan | Fixture disitir | Putaran | Perencana | Berhenti |
| --- | --- | ---: | ---: | --- |
| Q07 #1 | M2, D2 | 2 | 1 | `evidence_enough` |
| Q07 #2 | **M2 saja** | 2 | 1 | `evidence_enough` |
| Q07 #3 | M2, D2 | 2 | 1 | `evidence_enough` |
| Q08 #1 | M2, D2, P2, D1 | 3 | 1 | `round_budget` |
| Q08 #2 | **M2, D2** | 3 | 1 | `round_budget` |
| Q08 #3 | M2, D2, P2, D1 | 3 | 1 | `round_budget` |

Rantai `M2 → D2 → P2` hanya lengkap **1/3** pada Q08 dan lampiran D2 hanya muncul **2/3** pada Q07. `round_budget` menunjukkan kebutuhan turunan masih dianggap belum terjawab saat anggaran putaran habis.

## Percakapan penuh 36 percobaan

| Ukuran | Nilai |
| --- | ---: |
| Lulus evaluator v2 | **35/36** |
| Error teknis | 0 |
| Pelanggaran isolasi | 0 |
| Parity failure | 0 |
| Cakupan klaim | 0,989 |
| Presisi sitasi | 0,860 |
| p50 / p95 | 7,5 dtk / 38,4 dtk |
| Perlu peninjauan manusia | 8 |

Satu kegagalan: `Q08` ulangan 1 menyitir `M2, D2` dan tidak memuat `P2`; berhenti pada `round_budget` setelah 3 putaran. Q08 ulangan 2–3 lulus 3/3 rantai. Q05 **3/3 lulus** pada seri ini.

## Investigasi Q05

Diagnostik langsung Q05 tiga kali:

```text
q05/Q05/1: fixtures=D1,D2,P2,M1,P1 rounds=1 planner=1 spaces=5 stop=planner_finish
q05/Q05/2: fixtures=D1,D2,P2,M1,P1 rounds=1 planner=1 spaces=5 stop=planner_finish
q05/Q05/3: fixtures=D1,D2,P2,M1,P1 rounds=1 planner=1 spaces=5 stop=planner_finish
```

Retrieval Q05 konsisten menemukan kelima sumber dalam satu putaran. Kegagalan Q05 pada seri sebelumnya karena itu **bukan kegagalan routing**, melainkan variasi sintesis/agen pada saat itu. Pada seri ini Q05 lulus 3/3.

## Keputusan gerbang rilis

**Belum terpenuhi.** Syarat yang sudah terbukti:

- Kontrol kosong 12/12, isolasi 12/12.
- Lima sumber 3/3, satu putaran, tanpa perencana.
- Q01–Q03 satu putaran, tanpa perencana.
- Tidak ada mode `legacy`/B mandiri, tidak ada error/isolasi/parity pada 36 percobaan.

Syarat yang belum terbukti:

- Q08 terkendali rantai `M2 → D2 → P2` baru 1/3; Q07 lampiran D2 2/3.
- Q08 penuh 2/3; satu percobaan berhenti `round_budget` tanpa P2.

Perbaikan yang disarankan sebelum rilis: buat penghentian berbasis kecukupan bukti yang tidak bergantung pada status klausa generik (`apa lampirannya`, `bagaimana mendapatkannya`), atau pastikan bukti P2/D2 selalu masuk konteks sintesis ketika trigger sudah ditemukan. Ukur ulang Q07–Q08 dan 36 percobaan penuh setelah perubahan; jangan menurunkan `MAX_ROUNDS` atau menambah panggilan judul tanpa pengukuran.

## Bukti

- [`results-empty.json`](results-empty.json), [`summary-empty.json`](summary-empty.json)
- [`five-source.json`](five-source.json)
- [`controlled-diagnostics.json`](controlled-diagnostics.json) — diagnostik langsung per percobaan
- [`diagnostics-normal.json`](diagnostics-normal.json) — diagnostik yang dipetakan dari log API ke 36 percakapan
- [`results-federated_multihop.json`](results-federated_multihop.json), [`cases-federated_multihop.ndjson`](cases-federated_multihop.ndjson)
- [`summary-bplusd-e-v1.json`](summary-bplusd-e-v1.json), [`evaluations-bplusd-e-v1.json`](evaluations-bplusd-e-v1.json)
- [`fixtures.json`](fixtures.json), [`quality-run-metadata.json`](quality-run-metadata.json), [`config.json`](config.json)

## Cara mengulang diagnostik

Harness ini adalah dependensi tes, bukan endpoint rilis. Ia memakai service retrieval produksi, PostgreSQL nyata, dan adapter nyata.

```sh
DATABASE_URL_TEST=... LIGHTRAG_ADAPTER_URL=... LIGHTRAG_SERVICE_TOKEN=... \
LIGHTRAG_SIGNING_SECRET=... LIGHTRAG_WORKSPACE_SECRET=... \
BENCH_FIXTURES=... BENCH_OUT=... \
npx tsx --tsconfig systems/platform/api/tsconfig.json scripts/knowledge-verify-bplusd.ts
```
