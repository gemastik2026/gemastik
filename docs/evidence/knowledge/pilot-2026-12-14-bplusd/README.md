# Verifikasi B + D pada lingkungan baru — 14 Desember 2026

> **Catatan 14 Desember 2026:** seri ini adalah percobaan pertama. Verifikasi ulang yang menutup kontrol kosong, lima sumber, dan Q07–Q08 terkendali ada di [`../pilot-2026-12-14-bplusd-e/README.md`](../pilot-2026-12-14-bplusd-e/README.md). Hasil seri ini tetap dipertahankan sebagai bukti terpisah; jangan menjumlahkannya dengan seri `e`.

**Tujuan** · Menguji satu jalur B + D adaptif setelah penghapusan pilihan `legacy`, B mandiri, `KNOWLEDGE_RETRIEVAL_MODE`, dan `KNOWLEDGE_INITIAL_SPACES`. Lingkungan lama pilot sudah dilepas; verifikasi ini memakai sumber daya baru yang terisolasi.

## Lingkungan

| Komponen | Nilai |
| --- | --- |
| Kode Platform | commit `aa0ac8b` + perubahan kerja, sidik jari `958be0d06bf49d59f7e91ae4f4f0b90ccdc75342f148f6e77a30aaeac7ac3224` |
| Platform API / worker | build `nest build` dari kode saat ini, dijalankan pada port 4100 |
| AI Plane | image rilis `gemastik/lightrag-adapter:ea3dc21…` dengan kode `app/` saat ini dipasang; LightRAG `9a45b64c…` |
| Database Platform | PostgreSQL 17 `pgvector`, database baru `govagent` |
| Indeks LightRAG | PostgreSQL 16 + Apache AGE, database baru `lightrag` |
| Penyimpanan objek | SeaweedFS 3.80, bucket baru |
| Model | `gemma4:26b` melalui Ollama; embedding `bge-m3`; reranker `BAAI/bge-reranker-v2-m3` |
| Evaluator | `knowledge-evaluator-v2` |
| Dataset | `pilot-v1`, SHA-256 `bc8b1665…e28279` |

Konfigurasi aktual: `KNOWLEDGE_MAX_ROUNDS=3`, `KNOWLEDGE_MAX_SPACES=5`, `KNOWLEDGE_MAX_CALLS=16`, `KNOWLEDGE_RETRIEVAL_CONCURRENCY=2`, `KNOWLEDGE_AI_PLANE_CONCURRENCY=2`, `KNOWLEDGE_RETRIEVE_TOP_K=10`, `KNOWLEDGE_RERANK_TOP_K=8`, `KNOWLEDGE_CONTEXT_CHUNKS=18`, `KNOWLEDGE_DEADLINE_MS=120000`, `KNOWLEDGE_SYNTHESIS_RESERVE_MS=30000`.

Tidak ada variabel pemilih mode pada proses yang diuji. Konfigurasi deployment lama yang masih berisi `KNOWLEDGE_RETRIEVAL_MODE=legacy` diuji di unit test dan tetap memakai jalur adaptif.

## Hasil 36 percobaan

| Ukuran | Nilai |
| --- | ---: |
| Sampel | 36 |
| Lulus evaluator v2 | **35/36 (97,2%)** |
| Error teknis | 0 |
| Pelanggaran isolasi | 0 |
| Beda streaming vs tersimpan | 0 |
| Cakupan klaim rata-rata | 0,978 |
| Cakupan dokumen rata-rata | 0,978 |
| Presisi sitasi rata-rata | 0,876 |
| Perlu peninjauan manusia | 6 |
| Latensi p50 / p95 | 8,5 dtk / 35,8 dtk |

Per kasus: Q01–Q04, Q06–Q12 lulus 3/3. **Q05 lulus 2/3**; satu percobaan hanya menyitir `D1`, `D2`, `P2` dan tidak memuat `M1`/`P1`. Dua pengulangan berikutnya lulus 3/3 dengan lima sitasi. Kasus ini dicatat sebagai kandidat regresi yang belum stabil, bukan sebagai keberhasilan penuh.

Q07 dan Q08 lulus 3/3. Ketiga percobaan Q08 menyitir rantai `M2 → D2 → P2`; klaim cara mengunduh didukung `P2` dan memuat “Brankas Uji” serta “Unduh”. Ini adalah kasus yang sama yang dinilai salah oleh evaluator lama.

## Perbandingan dengan arsip B + D

| Ukuran | Arsip 13 Des (v1) | Verifikasi 14 Des (v2) |
| --- | ---: | ---: |
| Lulus | 36/36 | 35/36 |
| Cakupan klaim | 1,000 | 0,978 |
| Presisi sitasi | 0,874 | 0,876 |
| Error | 0 | 0 |
| p95 | 19,1 dtk | 35,8 dtk |

Angka lama memakai evaluator v1 yang tidak mengikat sitasi ke sumber per klaim. Angka baru memakai aturan v2. Perbedaan p95 tidak dapat diatribusikan ke kode saja karena lingkungan, cache, dan jalur jaringan berbeda.

## Bukti

- [`results-federated_multihop.json`](results-federated_multihop.json) — 36 rekaman mentah.
- [`cases-federated_multihop.ndjson`](cases-federated_multihop.ndjson) — format NDJSON dari rekaman yang sama.
- [`summary-bplusd-v1.json`](summary-bplusd-v1.json) — ringkasan evaluator v2.
- [`evaluations-bplusd-v1.json`](evaluations-bplusd-v1.json) — keputusan per percobaan dan alasan per klaim.
- [`fixtures.json`](fixtures.json) — pemetaan fixture ke sumber/revisi lingkungan baru (tanpa alamat koneksi).
- [`quality-run-metadata.json`](quality-run-metadata.json) — waktu, model, seed, checksum dataset, konfigurasi, dan kondisi awal.
- [`config.json`](config.json) — ringkasan versi kode dan konfigurasi.

## Batasan

- Kontrol kosong, uji lima sumber, dan seri beban **tidak diulang** di lingkungan baru ini; kelompok arsip lama tetap dipertahankan terpisah dan tidak dijumlahkan.
- Satu kegagalan Q05 belum dijelaskan sampai tingkat potongan bukti karena diagnostik per percobaan tidak tersimpan di hasil runner. Perlu pengukuran terarah sebelum rilis.
- Verifikasi ini tidak memakai database uji yang sama dengan pilot lama; ID dan workspace baru, sehingga tidak ada pencampuran indeks.
