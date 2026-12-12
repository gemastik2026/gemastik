# Tahap 6 — Verifikasi dan simulasi peluncuran lokal

Dokumen ini merangkum bukti yang dijalankan pada 13 Desember 2026 dari worktree
`C:\Users\faishal\Documents\gemastik-mcp-apps`, branch `fitur/mcp-apps-sdk-2`.

## Lingkungan

- Node 22.24.0 / npm 10.9.9 portabel di `.data/tooling` (runtime global tidak diubah).
- Compose project `gemastik-mcp-apps`, jaringan `gemastik-mcp-apps_default`.
- Port host: web platform 13000, API 14000, DB 15432, SeaweedFS 18333; PPID DB 15433,
  API 18000, web 15173, MCP 18001; Dukcapil API 18100/MCP 18101; DPMPTSP API 18200/MCP 18201.
- Browser acceptance memakai build produksi platform-web pada `http://localhost:3001`
  agar watcher Next.js tidak membebani Docker Desktop selama pengujian panjang.
  API, MCP, database, dan SeaweedFS tetap memakai stack Compose terisolasi.
- Data yang dipakai sintetis. Tidak ada merge, push, atau deploy.
- Versi paket dan image: `13-versions.md`.

## Hasil transport 12 layanan

Bukti: `acceptance-12-layanan.json` — **14 checks, 0 failed**.

| Instansi | Layanan | Bukti |
| --- | --- | --- |
| PPID | Permohonan Informasi | tiket `049/PPID/XII/2026`; percobaan kedua `duplicate` |
| PPID | Keberatan Informasi | tiket `001/KBR/XII/2026`; induk tervalidasi |
| PPID | Informasi Publik | pencarian + statistik, `total=49` |
| PPID | Status PPID | tiket induk dan keberatan anak terbaca |
| Dukcapil | KTP Elektronik | tiket `DKP-2026-FB716D35`; `duplicate` |
| Dukcapil | Akta Kelahiran | tiket `DKP-2026-A31C0A93`; `duplicate` |
| Dukcapil | Pindah Domisili | tiket `DKP-2026-F337BED4`; `duplicate` |
| Dukcapil | Status Pengajuan | daftar tiket + paginasi |
| DPMPTSP | Rekomendasi Penelitian | tiket `DPM-2026-C93EF982`; `duplicate` |
| DPMPTSP | Izin Reklame | tiket `DPM-2026-CAC7707F`; `duplicate` |
| DPMPTSP | Izin Tenaga Kesehatan | tiket `DPM-2026-210069F7`; `duplicate` |
| DPMPTSP | Status Pengajuan | tiket dapat dibuka per tiket; NIK menampilkan izin terkait |

## Penerimaan platform lintas instansi

Bukti: `platform-acceptance.json` — **24 passed, 0 failed**.

Mencakup katalog skill dan kapabilitas tiga koneksi, consent dan review PPID sampai
tepat satu tiket, penolakan/pembatalan tanpa transaksi, klik ganda, Dukcapil, DPMPTSP,
dua kartu visual yang sengaja ditinggalkan terbuka, dan audit tanpa byte dokumen.

## Pengujian browser

| Skenario | Desktop | Layar sempit | Bukti |
| --- | --- | --- | --- |
| Formulir PPID dan penerimaan tiket | lulus | lulus | `browser-formulir-ppid.json` (11/11), `browser-formulir-*.png` |
| Aplikasi baca Status PPID | lulus | lulus | `browser-read-app.json` (5/5), `read-app-status-*.png` |
| Pencarian, muat ulang, navigasi hasil | lulus | lulus | `09-read-navigation.json` (11/11), `09-*.png` |
| Perpindahan pengajuan ke Status PPID | lulus | — | `11-status-handoff.json` (3/3), `11-status-handoff.png` |
| Matriks 12 layanan | lulus | lulus | `matrix/matrix.json` (29/29), 24 tangkapan layar |

Matriks 12 baris dijalankan oleh `node scripts/acceptance-browser-matrix.mjs`. Setiap
baris membuat percakapan warga, mengaktifkan skill, menyemai draf bila layanan
pengajuan, lalu memeriksa panel formulir atau aplikasi baca pada 1280px dan 430px.
Hasil: **29/29 checks**, 12 baris, 24 tangkapan layar, dan empat pemeriksaan bahwa
aplikasi baca tidak membuat draf/transaksi.

Pengujian browser memeriksa iframe sandbox lintas origin, validasi dan fokus kesalahan
pertama, modal tiket resmi, salin nomor tiket, muat ulang, tab sempit tanpa luapan
horizontal, serta tidak adanya operasi baru dari aplikasi baca.

## Pengujian siklus SDK, koneksi baru, dan resiliensi

- `node scripts/acceptance-sdk2-lifecycle.mjs` — **28/28**: discovery, baca resource
  UI, opener tanpa transaksi, tool baca, penutupan sesi, pemutusan koneksi saat
  operasi berlangsung, pengiriman ulang dengan kunci idempoten, dan status setelah
  pemulihan. Bukti: `07-sdk2-lifecycle.json`, `07-sdk2-lifecycle.txt`.
- `node scripts/acceptance-new-connection.mjs` — **6/6**: koneksi baru disetujui
  admin, ditemukan, skill aktif, dan layanan dibuka Gov-Agent tanpa cabang nama
  instansi. Bukti: `08-new-connection.json`, `08-new-connection.png`.
- `node scripts/acceptance-browser-read-navigation.mjs` — **11/11**: pencarian
  Informasi Publik, muat ulang, pencarian tiket dari percakapan, navigasi halaman
  status, desktop + sempit, dan nol draf/transaksi baru. Bukti:
  `09-read-navigation.json`, `09-*.png`.
- `node scripts/acceptance-security-resilience.mjs` — **8/8**: isolasi sesi warga,
  adaptor hanya `read_app_state`, penolakan tool transaksi dan tool di luar skill,
  keyboard Enter, fallback saat resource gagal, serta tidak ada NIK/byte dokumen
  di log. Bukti: `10-resilience.json`, `10-*.png`.
- `node scripts/acceptance-browser-status-handoff.mjs` — **3/3**: kartu tawaran
  Status PPID, penerimaan tanpa lookup baru, dan tiket pengajuan yang sama terbaca
  di aplikasi status. Bukti: `11-status-handoff.json`, `11-status-handoff.txt`.

## Pengujian lintas proses

- `npm run test:ppid-cross-plane` — **3/3**: discovery 12 tool MCP v2 dan alur
  permohonan/keberatan sampai PostgreSQL. Bukti: `13-ppid-cross-plane.txt`.
- `node scripts/test-instansi-cross-plane.mjs` — **3/3**: Dukcapil dan DPMPTSP
  membangun API + MCP nyata, menulis tiket tepat satu per kunci idempotensi, dan
  memakai database SQLite terpisah. Bukti: `13-instansi-cross-plane.json`.

## Kualitas dan unit test

`npm run verify` menjalankan layout, cutover PPID, Dockerfile, quality gate, seluruh
unit test workspace, build Compose, dan validasi Compose. Log lengkap:
`13-verify.log`; validasi Compose terpisah: `13-verify-compose.txt` (exit 0).

Ringkasan workspace:

- `@gemastik/mcp-apps`: 7 lulus.
- `@gemastik/platform-web`: 821 lulus, 2 dilewati.
- `@gemastik/platform-api`: 105 lulus, 18 dilewati.
- `@gemastik/ppid-api`: 27 lulus.
- `@gemastik/ppid-mcp-server`: 138 lulus, 3 dilewati.
- `@gemastik/ppid-web`: 48 lulus.
- `@gemastik/dukcapil-api`: 27 lulus.
- `@gemastik/dukcapil-mcp-server`: 18 lulus.
- `@gemastik/dpmptsp-api`: 28 lulus.
- `@gemastik/dpmptsp-mcp-server`: 16 lulus.

## Simulasi aktivasi bertahap

Urutan aktivasi diuji dengan data sintetis pada stack yang sama:

1. **Pilot PPID — Permohonan Informasi.** Formulir browser desktop/sempit lulus,
   consent dan review menghasilkan tiket resmi, dan klik ganda tetap satu transaksi.
2. **PPID — Keberatan Informasi.** Tiket keberatan dibuat dengan tiket induk yang
   divalidasi; status PPID menampilkan permohonan dan keberatan anak.
3. **Satu layanan per instansi lain.** Dukcapil KTP Elektronik dan DPMPTSP Izin
   Reklame melewati runtime review yang sama dan menerbitkan tiket masing-masing.
4. **Sisa pengajuan.** Akta Kelahiran, Pindah Domisili, Rekomendasi Penelitian, dan
   Izin Tenaga Kesehatan lulus pada penerimaan 12 layanan.
5. **Aplikasi baca.** Informasi Publik, Status PPID, Status Dukcapil, dan Status
   DPMPTSP membaca data tanpa membuat draf atau transaksi baru.

Simulasi regresi:

- **UI/resource gagal.** Permintaan resource aplikasi diblokir; UI menampilkan
  "Aplikasi layanan tidak dapat dimuat. Lanjutkan melalui chat." dan composer chat
  tetap tersedia (`10-resilience.json`, `10-resource-failure.png`).
- **Transport terputus.** Container PPID MCP dihentikan; panggilan berubah menjadi
  `FAIL fetch failed`. Container yang sama dinyalakan kembali, `/readyz` menjadi
  `200`, dan panggilan berikutnya `OK` (`12-transport-recovery.txt`). Tidak ada
  perubahan lockfile atau image yang diperlukan untuk pemulihan.

## Catatan dan risiko

- Pengujian browser perwakilan mencakup tiga jalur UI (formulir pengajuan, perpindahan
  status, aplikasi baca). Delapan formulir memakai satu komponen schema-driven yang sama;
  empat aplikasi baca memakai satu komponen status/pencarian yang sama. Matriks 12 layanan
  diverifikasi pada transport MCP nyata dan API instansi.
- `npm ci` di host Windows memerlukan Visual Studio untuk `better-sqlite3` 12.11.1.
  Instalasi host dijalankan sebagai `npm ci --ignore-scripts` lalu prebuild ABI 127
  dipulihkan; `better-sqlite3` diuji dengan query in-memory. `npm ci` normal berhasil
  di image `node:22-bookworm` selama build Docker.
- Tidak ada data sensitif (nilai NIK, byte dokumen) yang ditulis ke bukti atau log.
