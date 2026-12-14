# Bukti kepemilikan dan publikasi banyak MCP per instansi

Tanggal: 14 Desember 2026. Lingkungan: stack lokal terprovisi (`gemastik-platform-api`, `platform-web`, PostgreSQL, tiga server MCP instansi) dan dua server fixture dengan penghitung panggilan.

## Ringkasan perubahan

- Migrasi baru `0017-mcp-publication-and-ownership.sql` setelah `0016`:
  - `published_revision`, `published_at`, `published_by`, dan `endpoint_identity`.
  - Riwayat `mcp_skill_revisions` agar revisi terbit tetap dapat dilayani saat draf baru belum diterbitkan.
  - `admin_disabled` pada tool dan skill; discovery tidak mengaktifkan ulang item yang dinonaktifkan admin.
  - `qualified_name` memakai `slug/connection_id/tool`, dan indeks unik tool aktif per koneksi.
  - Trigger identitas endpoint lintas pemilik dan trigger pencabutan publikasi saat endpoint/autentikasi berubah.
  - `set_mcp_connection_publication`, view `mcp_runtime_connections`, dan pemeriksaan publikasi di fungsi tawaran.
- API: `PUT /platform/mcp/connections/:id/publication` dan `PUT /workspaces/:slug/mcp/connections/:id/publication`; pemilik eksplisit pada portal platform; rute uji tool dan aktivasi tool terikat ke ID koneksi.
- Runtime: pencarian skill, pemuatan MCP, tawaran, keputusan, sesi, formulir, MCP App, dan percakapan memakai revisi terbit dan satu koneksi aktif.
- Seed: resolusi slug instansi, pencarian berdasarkan pemilik + nama/identitas, paginasi penuh, idempoten, publikasi hanya dengan `--publish`.
- UI: status publikasi, jumlah tool/skill, tombol Publikasikan/Tarik publikasi, pemilik terkunci saat edit.

## Hasil perintah

| Perintah | Hasil |
| --- | --- |
| `npm run quality` | Lulus: lint, typecheck, Prettier, Ruff, SQLFluff, Dockerfile lint |
| `npm test` | Lulus: 823 tes platform web, 130 tes platform API, seluruh workspace lain |
| `npx vitest run test/integration/mcp-ownership.test.ts` | Lulus pada PostgreSQL hasil migrasi (`0017`) |
| `npm run seed:mcp-connections -- --publish` dua kali | ID, revisi, dan publikasi identik; lihat `seed-run-1.txt` dan `seed-run-2.txt` (hash sama) |
| `npm run test:mcp-ownership` | 29/29 lulus |
| `npm run test:acceptance-12` | 14/14 lulus (12 layanan awal) |
| `npm run test:new-connection` | 7/7 lulus |
| `npm run test:sdk2-lifecycle` | 28/28 lulus |
| `npm run test:instansi-cross-plane` | 3/3 lulus |
| `node scripts/acceptance-mcp-recovery.mjs` | 5/5 lulus |
| `npm run verify` | Terhenti di `docker compose build` karena registry npm di dalam Docker gagal (`npm ci` exit 1, `failed to receive status: rpc error ... EOF`). Bukan kegagalan kode; quality, tes, build workspace, dan E2E di atas sudah dijalankan terpisah. |
| `npm run build --workspace @gemastik/platform-api` dan `--workspace @gemastik/platform-web` | Lulus (Nest build dan Next production build) |

## Matriks A01–A12

| ID | Bukti | Hasil |
| --- | --- | --- |
| A01 | `acceptance-mcp-ownership.txt`, `seed-run-1.txt`, `seed-run-2.txt`, `inventory-final.txt` | Lulus |
| A02 | `ownership-migration-dry-run.json`, `ownership-migration-applied.json`, `ownership-migration-conflict-result.json`, `restore-exercise.txt` | Lulus; konflik nama gagal aman tanpa mengubah baris, trigger kembali aktif (`tgenabled = O`), cadangan dipulihkan dan migrasi tanpa pending |
| A03 | `acceptance-mcp-ownership.txt` (A03) | Lulus |
| A04 | `acceptance-mcp-ownership.txt` (A04) | Lulus |
| A05 | `acceptance-mcp-ownership.txt` (A05) | Lulus |
| A06 | `acceptance-mcp-ownership.txt` (A06, penghitung `{a:0,b:0}`) | Lulus |
| A07 | `acceptance-mcp-ownership.txt` (A07, pemanggilan terpisah A/B) | Lulus |
| A08 | `acceptance-mcp-ownership.txt` (A08), `mcp-ownership.test.ts` | Lulus |
| A09 | `acceptance-mcp-ownership.txt` (A09) | Lulus |
| A10 | `acceptance-mcp-ownership.txt` (A10) | Lulus |
| A11 | `acceptance-mcp-ownership.txt` (A11) | Lulus |
| A12 | `acceptance-12-layanan.txt`, `recovery-exercise.json`, `restore-exercise.txt` | Lulus |

## Bukti nol panggilan lintas instansi

Dua server fixture memakai nama tool `fixture.status` dan URI skill yang sama. Penghitung dipasang di masing-masing server:

- Uji tool koneksi A: `{ "a": 1, "b": 0 }`
- Uji tool koneksi B: `{ "a": 1, "b": 1 }`
- Admin Dukcapil memakai ID koneksi/tool PPID: HTTP 404 dan `{ "a": 0, "b": 0 }`

Angka lengkap ada di `acceptance-mcp-ownership.json` pada bagian `checks` A07/A06 dan `counters`.

## Bukti pemulihan

`recovery-exercise.json` mencatat:

- Dukcapil sehat sebelum gangguan.
- Saat kontainer MCP Dukcapil dihentikan, koneksi Dukcapil `unhealthy` dan PPID tetap `healthy`.
- Setelah kontainer dinyalakan, Dukcapil kembali `healthy` pada percobaan ke-6.

## Tangkapan layar

- `workspace-dukcapil.png`: admin Dukcapil melihat dua koneksi (Dukcapil dan Antrean), status publikasi dan hitungan.
- `workspace-platform.png`: admin platform melihat seluruh pemilik.

## Catatan lingkungan

- Publikasi lama dipertahankan hanya untuk tiga koneksi layanan yang sudah sehat dan terverifikasi; pemindahan pemilik memakai pemetaan ID eksplisit di `ownership-mapping.json`, bukan kemiripan nama.
- Tidak ada endpoint pindah pemilik. Trigger `mcp_connections_owner_immutable` tetap menolak edit biasa.
- Token, kata sandi, dan isi formulir tidak dimasukkan ke bukti.
