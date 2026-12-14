# Perbandingan inventaris

## Sebelum migrasi

| ID | Nama | Pemilik aktual | Endpoint | Revisi | Status | Keputusan |
| --- | --- | --- | --- | --- | --- | --- |
| `33970125-631c-4bea-94b2-06191dbb57a2` | PPID | platform | `http://ppid-mcp-server:8001/mcp` | 41 | healthy | Pindah ke instansi `ppid`, publikasi dipertahankan |
| `d5e124e0-6f35-4ee7-b7da-683bc1b84880` | Dukcapil | platform | `http://dukcapil-mcp-server:8101/mcp` | 11 | healthy | Pindah ke instansi `dukcapil`, publikasi dipertahankan |
| `3aaaf4b4-300f-4087-a5ad-70d116e65618` | DPMPTSP | platform | `http://dpmptsp-mcp-server:8201/mcp` | 10 | healthy | Pindah ke instansi `dpmptsp`, publikasi dipertahankan |

Tidak ada `PPID Adapter` pada data aktual. Tidak ada konflik endpoint/name pada inventaris awal. Pemetaan memakai ID eksplisit di `ownership-mapping.json`.

## Sesudah migrasi dan seed

| ID | Nama | Pemilik | Endpoint | Revisi | Publikasi | Tool | Skill |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `33970125-631c-4bea-94b2-06191dbb57a2` | PPID | ppid | `http://ppid-mcp-server:8001/mcp` | 41 | 41 | 334 baris riwayat | 4 |
| `d5e124e0-6f35-4ee7-b7da-683bc1b84880` | Dukcapil | dukcapil | `http://dukcapil-mcp-server:8101/mcp` | 13 | 13 | 129 baris riwayat | 5 |
| `8d9d6bdc-505d-4ce7-9a65-4d5b038c32b4` | Antrean | dukcapil | `http://dukcapil-mcp-server:8101/mcp` | 1 | 1 | 16 | 4 |
| `3aaaf4b4-300f-4087-a5ad-70d116e65618` | DPMPTSP | dpmptsp | `http://dpmptsp-mcp-server:8201/mcp` | 10 | 10 | 97 baris riwayat | 5 |

ID koneksi, kredensial terenkripsi, ID tool/skill, referensi sesi, dan audit historis dipertahankan. Tidak ada penggabungan atau penghapusan otomatis.

## Simulasi konflik

`ownership-mapping-conflict.json` memakai ID PPID dengan nama yang salah. Hasil: status `conflict`, proses berhenti dengan exit code 1, dan baris PPID tidak berubah. Trigger `mcp_connections_owner_immutable` diperiksa kembali sebelum commit dan tetap aktif.
