# Catatan operasi pembersihan pilot — 14 Desember 2026

**Status** · Selesai untuk sumber daya pilot lama. Verifikasi B + D di lingkungan baru juga selesai dan lingkungan verifikasi sudah dilepas. Satu kasus Q05 masih menjadi kandidat regresi.

## 1. Bukti yang diamankan lebih dulu

| Artefak | SHA-256 | Lokasi |
| --- | --- | --- |
| Arsip runner + evidence | `e43388a43015ee01a033f59367208bfa1451bc639e26db5c8407df8c9d9d18e8` | `/home/faishal/pilot-cleanup-backup-2026-12-14/runner-2026-12-14.tar.gz` |
| Direktori kerja LightRAG uji | `7fe9df27932e2b593178e37c5750bcaaf02add776b5029cb13c2302d7086ba98` | `lightrag-2026-12-14.tar.gz` |
| Dump database Platform uji | `1a07d493043d610d0b77b30aea8ae0c46bd8c3cae70a3f9edb668cf55648bdc9` | `bench-db-2026-12-14.dump` |
| Inventaris objek S3 (62 objek) | `c392c90379543dcd58256b2da58ed5bb2970277703f2f74589bc0eaa65701611` | `s3-objects.json` |
| Peta generasi privat | `728e4dc6635b5e64f14c3bafbbcbe68f82c5e22fd311a13fcdb3d167c9ae16a1` | `generation-map.json` |
| Hasil simulasi residu | `e85c2ec99d354245c8ec70da3625bd0250522dcba953bc986fa90fd05265f542` | `residue-cleanup.json` |
| Hasil pembersihan graf | `67fbd6b66ec5b3b8148c763c899f3b5b72401afadb44810b57e772d64d146768` | `graph-cleanup.json` |
| Kueri kontrol | `d82fecdf6d27527797d19e1dd4a360e77b539a56e2dbdd6955012fc7e6748be2` | `control-queries.ndjson` |
| Log pembatalan publikasi | `df8d7f9c571fa32c788b3303b33abe6fe8968281bc29f868350a086ea141d0d7` | `unpublish-log.json` |

Berkas arsip dapat dibaca kembali: `tar -tzf` mencantumkan 48 entri runner dan 50 entri LightRAG; `pg_restore --list` mencantumkan 883 objek. Tidak ada salinan `docker inspect` mentah di repo. Peta ID operasional dan kredensial hanya ada di direktori privat di atas.

## 2. Peta kepemilikan

- 16 generasi Platform uji: 6 aktif, 10 `cleaned`.
- 11 namespace LightRAG dimiliki pilot: 7 namespace generasi aktif, 3 namespace sisa cache dari generasi `cleaned`, dan 1 namespace uji asap `w_a0fab…` tanpa baris di database uji.
- 62 objek di bucket `knowledge-files`, total 8.444 byte, semuanya dicatat dengan SHA-256.
- Tidak ada namespace yang ambigu. Namespace milik AI Plane utama tidak disentuh.

Alias publik dipakai di laporan; ID lengkap tidak dicetak di repo.

## 3. Penghentian lalu lintas dan pembatalan publikasi

- Tidak ada proses runner aktif, tidak ada crontab, dan tidak ada pemicu terjadwal.
- Kebijakan baca publik dicabut untuk Dukcapil Uji, DPMPTSP Uji, PPID, dan Dinkes Uji melalui `set_knowledge_space_public_read(..., false, ...)`. Space terbatas X1 tetap tanpa kebijakan publik; X2 tetap tidak terbit.
- Sepuluh sumber yang `serving` dibatalkan melalui API admin (platform dan admin per institusi) dengan idempotency key. Tidak ada perubahan tabel secara langsung untuk pembatalan.
- Worker menyelesaikan seluruh publication job. Hasil akhir: 0 sumber `serving`, 0 job tertunda, 0 lease aktif, 6 pointer generasi menunjuk generasi kosong.

## 4. Residu di penyimpanan bersama

| Residu | Sebelum | Sesudah | Tindakan |
| --- | ---: | ---: | --- |
| Dokumen/status/potongan/vektor/entitas/relasi pilot | dokumen aktif | 0 | Dihapus oleh worker melalui adapter |
| Cache LLM namespace pilot | 309 entri | 0 | Penghapusan khusus namespace setelah simulasi; 1.695 entri workspace lain tidak berubah |
| Graf AGE namespace pilot | 11 skema, 0 simpul/0 sisi | 0 skema | `drop_graph` setelah verifikasi kosong |
| Dokumen uji asap `cccc…` | 1 dokumen | 0 | Dihapus melalui API mutasi adapter |
| Registry adapter pilot | metadata tanpa dokumen hidup | dipertahankan | Catatan audit, bukan konten yang dapat dicari |

Tidak ada tabel, skema bersama, atau database LightRAG yang dihapus.

## 5. Kontrol layanan utama

Kueri kontrol yang sama dijalankan pada workspace nonpilot yang sama sebelum dan sesudah pembersihan residu:

- Sebelum: 3 potongan, kunci dokumen `56088b26…`, `880319d7…`, `e8819811…`.
- Sesudah: 3 potongan, kunci dokumen yang sama.
- Adapter AI Plane utama: `/health` = 200.
- Kueri ke workspace pilot setelah pembersihan: 0 potongan.

## 6. Sumber daya yang dilepas

| Jenis | Target | Alasan |
| --- | --- | --- |
| Container | 6 API uji, 1 worker, 1 adapter uji, 1 PostgreSQL uji, 1 SeaweedFS, 1 S3 gateway | Semua terhubung ke sesi pilot dan tidak punya pemakai lain |
| Jaringan | `gemastik-bench-default` | Tidak ada container tersisa |
| Volume | `gemastik_bench_pgdata`, `gemastik_bench_seaweed`, satu volume anonim S3 | Sudah dicadangkan dan diverifikasi |
| Direktori | `/home/faishal/gemastik-bench`, `/tmp/platform-seaweedfs` | Runner/evidence sudah diarsipkan |
| Image | tag `gemastik/platform-api:bench`, `gemastik/lightrag-adapter:bench` | Tidak ada container lain yang memakai |

Simulasi sebelum tindakan menemukan 18 target. Simulasi setelah tindakan menemukan **0 target aktif**. Simulasi kedua juga 0. Semua container, volume, jaringan, dan image utama AI Plane tetap berjalan.

## 7. Yang dipertahankan

- Adapter AI Plane utama, PostgreSQL LightRAG utama, inference, MinerU, Firecrawl, dan jaringan utama.
- Repo, dataset, evidence, serta backup privat di luar container dan volume yang dilepas.
- Registry metadata adapter untuk audit; tidak berisi dokumen hidup.

## 8. Pekerjaan yang belum selesai

- Verifikasi ulang seri `e` menunjukkan kontrol kosong 12/12, lima sumber 3/3, Q01–Q03 satu putaran, tetapi Q08 terkendali hanya 1/3 lengkap `M2 → D2 → P2` dan Q08 penuh 2/3. Gerbang rilis belum terpenuhi. Lihat [`pilot-2026-12-14-bplusd-e/README.md`](../pilot-2026-12-14-bplusd-e/README.md).
- Q05 pada seri sebelumnya gagal 1/3, tetapi pada seri `e` lulus 3/3 dan diagnostik langsung menemukan kelima sumber dalam satu putaran; kegagalan lama dicatat sebagai variasi sintesis/agen, bukan routing.
- Diperlukan perbaikan kecukupan bukti/putaran agar P2 dan D2 konsisten masuk konteks ketika trigger sudah ditemukan. Setelah itu ukur ulang Q07–Q08 dan 36 percobaan penuh.
- Peninjauan duplikasi catatan keterbatasan Q08 dan hingga tiga kueri judul per space tetap ditunda ke pekerjaan terpisah.
