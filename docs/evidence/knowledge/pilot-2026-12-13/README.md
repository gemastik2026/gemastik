# Bukti benchmark sintesis lintas knowledge space — pilot-v1

Tanggal: 13–14 Desember 2026
Lingkungan: terisolasi di `ai-server`, AI Plane nyata + PostgreSQL + SeaweedFS + worker Platform API.
Dataset: [`docs/quality/benchmark-knowledge-pilot.json`](../../../quality/benchmark-knowledge-pilot.json) (`pilot-v1`), ditambah satu space publik kelima untuk uji perluasan lima sumber.

> Angka pada bagian “Ringkasan” adalah keluaran **evaluator lama (v1)** dan dipertahankan apa adanya. Koreksi yang dapat direproduksi, termasuk tiga Q08 yang salah dinilai lulus, rerata Q08 terkendali 0,278, dan pemisahan kontrol kosong, ada di [koreksi-evaluasi.md](koreksi-evaluasi.md) dengan versi evaluator `knowledge-evaluator-v2` dan sumber perhitungan.

## Ringkasan

| Mode | Percobaan | Lulus | Cakupan dokumen | Cakupan klaim bersitasi | Presisi sitasi | Pelanggaran isolasi | Beda streaming vs tersimpan | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `legacy` (baseline lama) | 36 | 0 | 0,250 | 0,000 | 0,141 | 0 | 5 | 4 |
| `federated` (B) | 36 | **36 (100%)** | 0,967 | **1,000** | 0,877 | 0 | 0 | 0 |
| `federated_multihop` (B + D) | 36 | **36 (100%)** | **1,000** | **1,000** | 0,874 | 0 | 0 | 0 |
| `federated` rute terkendali Q07–Q08 | 12 | 0 | 0,389 | 0,389 | 0,708 | 0 | 0 | 0 |
| `multihop` rute terkendali Q07–Q08 | 12 | **12 (100%)** | **1,000** | **1,000** | 0,717 | 0 | 0 | 0 |
| Lima sumber adaptif (live) | 3 | **3 (100%)** | lima space | lima kebutuhan | — | 0 | 0 | 0 |

Kontrol kosong (sebelum dokumen dimuat): 12 pertanyaan, **0 sitasi**, 0 penanda terlarang, 12/12 tanpa jawaban berbasis knowledge. Satu percobaan Q08 berhenti karena batas langkah model sebelum sempat memberi jawaban; tidak ada sitasi atau fakta yang lolos.

Kesimpulan: B memenuhi seluruh cakupan yang dapat dijangkau router awal. D memberi manfaat terukur pada rute terkendali: cakupan klaim bersitasi naik dari 0,389 menjadi 1,000 dan kelulusan 0/12 menjadi 12/12. Pada mode percakapan penuh, D tidak menurunkan hasil sederhana: 36/36 tetap lulus dan cakupan dokumen naik 0,967 → 1,000.

## Lingkungan dan versi

| Komponen | Nilai |
| --- | --- |
| Server | `ai-server`, 2 × RTX 3090 24 GB, 31 GB RAM |
| AI Plane | image turunan `gemastik/lightrag-adapter:ea3dc21…`, commit LightRAG `9a45b64c2ee25b1d806e90db926a8af37480bb16` |
| Model jawab/ekstraksi | `gemma4:26b` melalui Ollama |
| Embedding / reranker | `bge-m3` 1024 dimensi / `BAAI/bge-reranker-v2-m3` |
| Platform API | `gemastik/platform-api:bench` (NestJS, Node 22) |
| Basis data uji | PostgreSQL `pgvector/pgvector:pg17`, database `govagent` pada container `bench-db`, volume `gemastik_bench_pgdata` |
| Penyimpanan objek | SeaweedFS 3.80 khusus uji, bucket `knowledge-files` |
| Indeks bersama | PostgreSQL LightRAG utama pada container `faishal-gemastik-ai-plane-lightrag-postgres-1`, database `lightrag`; namespace pilot dipisahkan oleh `workspace`/skema `w_<hash>` dan bukan database terpisah |
| Isolasi | project/container `bench-*`, database Platform uji dan bucket khusus, akun admin khusus uji |
| Checksum paket | `sha256` dataset dihitung terpisah dari runner dan dicatat di [`checksums.sha256`](../cleanup-2026-12-14/checksums.sha256); runner hanya mengirim `case.query` dan tidak menghitung checksum dataset. Checksum yang tercatat saat eksperimen dibedakan dari checksum arsip yang dihitung ulang pada 14 Desember 2026 |

Konfigurasi final yang diukur:

```text
KNOWLEDGE_RETRIEVAL_MODE=federated_multihop   # produksi bawaan tetap legacy
KNOWLEDGE_MAX_ROUNDS=3
KNOWLEDGE_MAX_SPACES=5
KNOWLEDGE_MAX_CALLS=16
KNOWLEDGE_RETRIEVAL_CONCURRENCY=2
KNOWLEDGE_AI_PLANE_CONCURRENCY=2
KNOWLEDGE_RETRIEVE_TOP_K=10
KNOWLEDGE_RERANK_TOP_K=8
KNOWLEDGE_CONTEXT_CHUNKS=18
KNOWLEDGE_DEADLINE_MS=120000
KNOWLEDGE_SYNTHESIS_RESERVE_MS=30000
```

`KNOWLEDGE_AI_PLANE_CONCURRENCY=3` sempat diukur. Pada 4 percakapan serentak muncul 8 kegagalan dari 16 permintaan karena AI Plane menolak kapasitas. Setelah diturunkan ke 2 dan sintesis diberi tiga percobaan validasi, 600/600 permintaan beban B/B+D selesai tanpa error. `KNOWLEDGE_MAX_CALLS` dinaikkan ke 16 setelah pengukuran: lima space dengan dua judul dokumen per space membutuhkan hingga 14 panggilan dalam satu putaran.

## Pemuatan data dan manifest

Waktu ingest awal: **244,3 detik** (indeks 0,9 detik, publikasi 236,8 detik) untuk 8 dokumen publik + 1 dokumen terbatas + 1 draf. Space publik kelima (Dinkes Uji, dokumen N1) diterbitkan berikutnya dengan publikasi awal sekitar 26,1 detik, lalu digunakan ulang pada pengulangan.

| Space | Dokumen aktif | Hasil pemeriksaan |
| --- | --- | --- |
| Platform | P1, P2 | tepat 2 |
| Dukcapil | D1, D2 | tepat 2 |
| DPMPTSP | M1, M2 | tepat 2 |
| PPID | I1, I2 | tepat 2; X2 tidak masuk manifest |
| Dinkes Uji (perluasan) | N1 | tepat 1 |
| Instansi terbatas uji | X1 | tepat 1; tidak pernah diaktifkan untuk agen |
| X2 | — | draf tidak terbit |

Kebijakan baca publik hanya diaktifkan eksplisit untuk Dukcapil, DPMPTSP, PPID, dan Dinkes Uji melalui `set_knowledge_space_public_read` dengan approver admin. Space terbatas tidak diaktifkan. Rincian ada di [`pilot-fixtures.json`](../pilot-fixtures.json), termasuk `N1` dan `spaces.dinkes`.

## Lima sumber adaptif (live)

Dokumen kelima: **N1 — “Simulasi izin tenaga kesehatan”** di space Dinkes Uji. Pertanyaan uji menuntut lima sumber sekaligus: pindah domisili, izin reklame reguler, arsip reklame PPID, pelacakan portal, dan izin tenaga kesehatan.

`five-source.json`: 3/3 lulus pada konfigurasi `KNOWLEDGE_RETRIEVAL_CONCURRENCY=2`. Setiap percobaan menyitir N1 bersama P1, D1, M1, dan I2; tidak ada dokumen terlarang. Diagnostik server di [`five-source-diagnostics.txt`](five-source-diagnostics.txt):

```text
uniqueSpaces=5  rounds=1  plannerCalls=0  retrievalCalls=14
needs: n1..n5 semua answered
```

Jadi kelima sumber dicari dalam satu putaran, tanpa memanggil perencana D, sesuai kriteria “jumlah sumber adaptif”. Unit test lima space juga dipertahankan sebagai pemeriksaan regresi.

## Hasil per mode

Data mentah per kasus: `results-<mode>.json`, `cases-<mode>.ndjson`; ringkasan: `summary-<mode>.json`. Urutan kasus diacak dengan seed `20261213`, tiga pengulangan per kasus, satu pemanasan per mode di luar skor, dan urutan mode dirotasi per pengulangan. Metadata lengkap: [`quality-run-metadata.json`](quality-run-metadata.json).

`results-rotated.json` adalah salinan acuan untuk 108 percobaan penuh; pecahan per mode dan ringkasannya dapat dibangun ulang dan sudah diverifikasi setara oleh `node scripts/knowledge-evidence.mjs`. Identitas semua seri, termasuk seri rute terkendali 12 rekaman dan 6 rekaman yang tidak boleh dijumlahkan, ada di [`series/README.md`](series/README.md).

### Baseline kosong

`summary-empty.json`: 12 sampel, 12 tanpa sitasi, 0 sitasi total, 0 penanda terlarang. Jawaban yang muncul hanya pesan keterbatasan, bukan fakta dari indeks. Satu kegagalan Q08 adalah `TOOL_LIMIT_REACHED` pada agen lama; tidak menghasilkan sitasi.

### Legacy

`summary-legacy.json`: 0/36 lulus. Agen global lama sering meminta klarifikasi atau menjawab tanpa memanggil retrieval; ketika retrieval dipanggil, ia berhenti pada workspace pertama. Ini baseline yang menunjukkan masalah yang diperbaiki, bukan target rilis.

### Federated (B)

`summary-federated.json`: 36/36 lulus, cakupan dokumen 0,967, cakupan klaim bersitasi 1,000, 0 pelanggaran isolasi, 0 parity failure, 0 error. p50 latensi 2,94 detik; p95 16,1 detik. Kasus abstain Q10/Q11 dan isolasi Q12 lulus tanpa penanda terlarang.

### Federated + adaptive multi-hop (B + D)

`summary-federated_multihop.json`: 36/36 lulus, cakupan dokumen 1,000, cakupan klaim bersitasi 1,000, 0 isolasi, 0 parity failure, 0 error. p50 3,29 detik; p95 19,1 detik. Pertanyaan sederhana tetap berhenti pada putaran pertama (Q01–Q03, Q12); Q07/Q08 memakai bukti prasyarat dan berhenti setelah bukti cukup.

### Perbandingan D pada rute terkendali

Rute awal dipin ke `dpmptsp-uji`. Pada B, pencarian berhenti setelah bukti dari DPMPTSP. Pada B+D, bukti M2 yang menyebut Dukcapil menjadi pemicu pencarian lanjutan ke Dukcapil, lalu D2/P2 untuk lampiran dan cara mengunduh.

| Kasus | B cakupan klaim | D cakupan klaim | B lulus | D lulus |
| --- | ---: | ---: | ---: | ---: |
| Q07 | 0,500 | 1,000 | 0/6 | 6/6 |
| Q08 | 0,333 | 1,000 | 0/6 | 6/6 |
| Total | 0,389 | 1,000 | 0/12 | 12/12 |

Semua sitasi berasal dari manifest aktif; tidak ada X1/X2.

## Beban dan latensi

Metode: campuran Q01/Q04/Q08, percakapan baru per permintaan, **100 sampel per tingkat per mode**, satu pemanasan per mode, dan urutan mode dirotasi per tingkat: 1) B → B+D, 2) B+D → B, 4) B → B+D. Metadata lengkap: [`load-series-metadata.json`](load-series-metadata.json); hasil: [`load-series.json`](load-series.json).

| Serentak | Mode | Sampel | Timeout | Ditolak kapasitas | Error | p50 TTFB | p95 TTFB | p50 total | p95 total |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | B | 100 | 0 | 0 | 0 | 3.010 ms | 3.417 ms | 3.014 ms | 3.423 ms |
| 1 | B+D | 100 | 0 | 0 | 0 | 3.040 ms | 12.106 ms | 3.045 ms | 12.110 ms |
| 2 | B+D | 100 | 0 | 0 | 0 | 4.336 ms | 17.905 ms | 4.341 ms | 17.909 ms |
| 2 | B | 100 | 0 | 0 | 0 | 4.575 ms | 5.315 ms | 4.580 ms | 5.320 ms |
| 4 | B | 100 | 0 | 0 | 0 | 8.082 ms | 10.632 ms | 8.087 ms | 10.637 ms |
| 4 | B+D | 100 | 0 | 0 | 0 | 12.884 ms | 38.865 ms | 12.888 ms | 38.871 ms |

Total 600/600 permintaan selesai tanpa timeout, penolakan kapasitas, error, atau parity failure. B+D lebih mahal pada ekor latensi karena putaran lanjutan dan sintesis, tetapi tetap di bawah tenggat 120 detik.

Catatan sintesis: bila model `gemma4:26b` tetap menghasilkan JSON tidak valid setelah tiga percobaan, platform memakai **fallback ekstraktif berbasis kutipan** dari bukti terpilih. Fallback tidak mengarang fakta dan tetap memberi sitasi; ini mencegah jawaban hilang saat beban tinggi.

## Pemeriksaan otomatis

- `test-platform-api.txt`: typecheck, lint, dan **121 unit test** Platform API lulus (22 integration test di-skip karena tanpa `DATABASE_URL_TEST`).
- `test-integration.txt`: **4 integration test** akses/lease/isolasi generasi PostgreSQL lulus terhadap database uji.
- `test-ai-plane.txt`: **157 test** unit/kontrak/keamanan AI Plane lulus.
- `scripts/lib/knowledge-evaluation.test.mjs`: **9 test** evaluator v2 lulus, termasuk regresi Q08 `M2/D2/D1` versus `M2/D2/P2`, sitasi asing, penanda tanpa rujukan, revisi salah, negasi, dan kontrol kosong.

Perintah yang dijalankan:

```sh
npm run typecheck --workspace @gemastik/platform-api
npm run lint --workspace @gemastik/platform-api
npm run test --workspace @gemastik/platform-api
DATABASE_URL_TEST=… npx vitest run test/integration/knowledge-access.test.ts --root systems/platform/api
cd systems/ai-plane && python -m pytest tests/unit tests/contract/test_api.py tests/security -q
node --test scripts/lib/knowledge-evaluation.test.mjs
node scripts/knowledge-evidence.mjs
node scripts/verify-evidence.mjs
```

Fixture emas AI Plane `docs/quality/lightrag-golden-evaluation.jsonl` tidak ada di checkout, sehingga `tests/acceptance` tidak dipakai untuk penilaian ini. Tujuh test kontrak OpenAPI yang membutuhkan `contracts/lightrag-adapter-v1.openapi.yaml` juga tidak tersedia di checkout; kegagalan tersebut pre-existing dan bukan bagian perubahan ini.

## Cara menjalankan runner

Runner aktif hanya menjalankan **satu endpoint B + D adaptif**. Tidak ada pemilihan mode, rotasi mode, atau skor di dalam runner. Penilaian dilakukan terpisah dan offline dengan `node scripts/knowledge-evaluate.mjs`. Runner hanya mengirim `case.query`; label dan pemetaan fixture tetap di sisi evaluator.

```sh
# Wajib untuk fase tulis: akun admin uji dan database uji.
export BENCH_ADMIN_EMAIL=... BENCH_ADMIN_PASSWORD=... BENCH_DATABASE_URL=...

# 1. Sebelum ada dokumen: rekam kontrol kosong.
node scripts/knowledge-benchmark.mjs --phase empty --base-url http://127.0.0.1:4100 \
  --session-dir docs/evidence/knowledge/runs/<run-id> --series-id <run-id> --model gemma4:26b

# 2. Muat pilot, tunggu indeks+publikasi, aktifkan kebijakan publik uji.
node scripts/knowledge-benchmark.mjs --phase load --base-url http://127.0.0.1:4100 \
  --session-dir docs/evidence/knowledge/runs/<run-id> --series-id <run-id> --model gemma4:26b

# 3. Space publik kelima + uji lima sumber.
node scripts/knowledge-benchmark.mjs --phase five-source --base-url http://127.0.0.1:4100 \
  --session-dir docs/evidence/knowledge/runs/<run-id> --series-id <run-id> --model gemma4:26b --repeats 3

# 4. Dua belas kasus pada B + D, tiga pengulangan.
node scripts/knowledge-benchmark.mjs --phase run --repeats 3 \
  --base-url http://127.0.0.1:4100 \
  --session-dir docs/evidence/knowledge/runs/<run-id> --series-id <run-id> --model gemma4:26b --seed 20261214

# 5. Beban 100 sampel/tingkat, satu endpoint.
node scripts/knowledge-benchmark.mjs --phase loadtest --samples 100 --warmup 1 \
  --base-url http://127.0.0.1:4100 \
  --session-dir docs/evidence/knowledge/runs/<run-id> --series-id <run-id> --model gemma4:26b

# 6. Evaluasi offline (tidak membuka jaringan).
node scripts/knowledge-evaluate.mjs --series results-federated_multihop.json=run-<run-id> \
  --run-dir docs/evidence/knowledge/runs/<run-id> \
  --fixtures docs/evidence/knowledge/runs/<run-id>/fixtures.json \
  --out docs/evidence/knowledge/runs/<run-id>/evaluation
```

Setiap fase menolak menimpa hasil yang sudah ada kecuali `--force true`. Peta fixture ditulis ke `<session-dir>/fixtures.json` dan tidak lagi dibaca dari direktori induk. `quality-run-metadata.json` mencatat commit kode, checksum dataset, model, seed, kondisi awal, dan konfigurasi aktual.

Untuk mereproduksi eksperimen lama tiga mode, gunakan arsip `results-rotated.json` dan evaluator offline. Bila percakapan lama harus dijalankan ulang, gunakan commit `aa0ac8b`; runner aktif tidak menyediakan sakelar mode.

Pada `ai-server`, runner dijalankan di dalam container Platform API dengan volume direktori evidence dan `--network host`, sehingga pengukuran tidak melewati terowongan SSH.

## Kriteria penerimaan

| Kriteria | Bukti |
| --- | --- |
| Cakupan akses | Integration test `knowledge_authorized_spaces`; X1 hanya di space terbatas; X2 draf tidak masuk manifest; 0 pelanggaran isolasi dan 0 penanda terlarang di semua mode. |
| Jalur sederhana | Q01–Q03 dan Q12 satu putaran; Q10/Q11 abstain tanpa sitasi; unit test “five needed spaces … without invoking planner”. |
| Sintesis | Q04–Q06 mencakup tiga sumber dan sitasi per klaim; penomoran global per `sourceId:revisionId` diuji; Q07–Q09 menguji prasyarat, biaya yang belum tersedia, dan konflik cakupan. |
| Jumlah sumber adaptif | **Live lima space**: `uniqueSpaces=5`, `rounds=1`, `plannerCalls=0`, 3/3 lulus; unit test lima space juga lulus. |
| Kedalaman adaptif | Rute terkendali Q07/Q08: B 0/12, D 12/12; D berhenti setelah bukti cukup; batas panggilan/waktu diuji unit. |
| Cabang independen | Unit test khusus: usulan duplikat, siklus, dan ID pemicu palsu ditolak; hanya cabang dengan bukti baru yang dijalankan. |
| Kuota bersama | Unit test budget panggilan, cadangan waktu, batas space, dan revisit space yang sudah dipilih saat batas tercapai; beban 4 serentak tanpa penolakan kapasitas. |
| Isolasi generasi | Lease per generasi dipegang sampai `finally`; unit test melepas lease saat sukses/gagal; integration test mempertahankan lease lama saat pointer generasi berganti. |
| Ketahanan | Unit test `RETRIEVAL_EMPTY` vs kegagalan dependensi, sintesis gagal → fallback ekstraktif, sitasi akhir di luar konteks → `SCOPE_VIOLATION` tanpa token. |
| Percakapan | 0 parity failure pada 36/36 B, 36/36 B+D, dan 3/3 lima sumber; streaming dan hasil setelah muat ulang sama. |

## Batasan

- Seluruh isi pilot dan space kelima sintetis; hasil bukan klaim akurasi layanan nyata.
- Fallback ekstraktif menjaga ketersediaan jawaban, tetapi kualitas redaksinya lebih rendah daripada sintesis model normal.
- D pada mode percakapan penuh jarang terpicu karena router awal sudah menemukan sumber yang sama; manfaat D paling jelas pada uji rute terkendali dan rantai yang benar-benar membutuhkan prasyarat.
- Latensi ekor B+D pada 4 percakapan serentak mencapai 38,9 detik (p95) dan rute terkendali D p95 22,1 detik; keduanya masih di bawah tenggat 120 detik tetapi menjadi calon penyetelan berikutnya.

## Penutupan pilot

Pilot ditutup pada 14 Desember 2026. Sumber daya pilot di `ai-server` sudah dilepas setelah bukti, peta generasi, dump database, dan inventaris objek diamankan. Layanan AI Plane utama dan workspace nonpilot diverifikasi tetap berfungsi. Rincian target, residu, kendali, dan backup ada di [`cleanup-2026-12-14/README.md`](../cleanup-2026-12-14/README.md).

Setelah pembersihan, aplikasi hanya memakai jalur **B + D adaptif**. `legacy`, B mandiri, `KNOWLEDGE_RETRIEVAL_MODE`, dan `KNOWLEDGE_INITIAL_SPACES` dihapus dari konfigurasi dan kode. Pengujian rute terkendali memakai dependensi tes, bukan sakelar produksi.

Verifikasi B + D di lingkungan baru menghasilkan 35/36 lulus, 0 error, 0 pelanggaran isolasi, dan 0 parity failure pada seri `e`. Kontrol kosong 12/12, lima sumber 3/3, dan Q01–Q03 selesai satu putaran tanpa perencana. Namun rantai Q08 terkendali `M2 → D2 → P2` hanya lengkap 1/3 dan Q08 penuh 2/3; satu percobaan berhenti `round_budget` tanpa `P2`. Gerbang rilis karena itu **belum terpenuhi**. Hasil lengkap ada di [`pilot-2026-12-14-bplusd-e/README.md`](../pilot-2026-12-14-bplusd-e/README.md).

Batasan yang tetap berlaku:

- Seluruh isi pilot sintetis; hasil bukan klaim akurasi layanan nyata.
- Kontrol kosong, uji lima sumber, dan seri beban belum diulang di lingkungan baru.
- Peninjauan duplikasi catatan keterbatasan Q08 dan hingga tiga kueri judul per space ditunda ke pekerjaan terpisah, sesuai rencana.
- Angka lama dan angka evaluator v2 dipisahkan; jangan mencampur keduanya dalam satu tabel keputusan.
