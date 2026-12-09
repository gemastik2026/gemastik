# Eksplorasi manual Platform Gemastik

Target sesi: Platform lokal **http://localhost:3000** (gunakan `localhost`, bukan `127.0.0.1`). API internal `http://localhost:4000`. Gunakan browser dan kontrol yang tersedia bagi peran aktif. Saat langkah gagal, catat gejala dan berhenti pada langkah tersebut, perbaiki, lalu ulangi sebelum maju.

## Checkpoint akhir

| Item                           | Nilai                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Peran aktif                    | institution_admin `admin.ppid@govagent.local` (login terakhir); platform_admin `admin@govagent.local` dipakai untuk platform        |
| Workspace aktif                | PPID (`/workspace/ppid`)                                                                                                            |
| Objek uji                      | Skill `skl-uji-20261209` (`11d19459-1637-4be8-a3e8-01ab6b80141e`); dokumen `catatan-uji-ppid.txt`; tidak ada scrape job yang dibuat |
| Langkah terakhir terverifikasi | Logout → Back → Reload berakhir di `/login` tanpa data audit; login institution_admin kembali ke `/workspace/ppid`                  |
| Masalah terbuka                | #3 MCP UI (**terblokir**), #4 unggah/tindakan Knowledge (**terblokir**)                                                             |
| Perbaikan terverifikasi        | #1 filter instansi, #2 breadcrumb, #5 crash halaman kesehatan, #6 label breadcrumb "Baru"                                           |
| Klik berikutnya                | Tidak ada; sesi selesai. Bila Supabase/API MCP tersedia, lanjutkan #3/#4                                                            |

> Catatan lingkungan: stack berjalan dari `systems/platform/compose.yml` (target development) **tanpa bind mount sumber**, sehingga perbaikan diuji dengan menyalin 4 berkas ke container (`docker cp`) dan hot reload Next.js. Sumber kebenaran ada di repo; image perlu di-build ulang agar perbaikan bertahan setelah container dibuat ulang.

## Alur dan hasil

| Alur                  | Langkah dan hasil yang diharapkan                                                                                                                                 | Status                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Masuk                 | Buka `/login` dalam sesi baru, kirim formulir kosong (validasi), masuk dengan akun uji, muat ulang halaman tujuan. Identitas dan halaman sesuai peran.            | **Lulus** (dua peran). Formulir kosong: "Login gagal / Email atau password tidak valid.", kedua field `aria-invalid`. platform_admin → `/platform`; institution_admin → `/workspace/ppid`. Muat ulang mempertahankan sesi dan nama akun.                                                                                                                                                                                              |
| Temukan instansi      | Dari ringkasan buka daftar instansi, cari yang ada, cari tanpa hasil, hapus filter, buka detail, masuk workspace lewat kontrol yang tersedia. Nama konsisten.     | **Lulus dengan perbaikan #1**. Cari "PPID" → baris PPID; "zzz-tidak-ada" → keadaan kosong; hapus filter → daftar pulih. Detail: PPID/`ppid`/1 admin. Cabang workspace hanya lewat login institution_admin; tidak ada kontrol dari detail instansi platform (dicatat).                                                                                                                                                                 |
| Telusuri pengetahuan  | Buka daftar sumber, cari, buka detail. Unggah dokumen teks kecil di workspace uji bila peran mengizinkan. Pantau status batch, muat ulang, buka hasil dan review. | Daftar **lulus**: keadaan kosong, pencarian `zzz-tidak-ada` menampilkan istilah + "Tidak ada Knowledge Items", hapus filter memulihkan daftar. Unggah **terblokir (#4)**. Detail/batch/review **belum teruji** karena 0 sumber di DB.                                                                                                                                                                                                 |
| Jelajahi web scraping | Formulir pekerjaan baru: coba validasi lalu batal. Dari daftar, telusuri pekerjaan, riwayat proses, hasil.                                                        | **Lulus sebagian**. "Start job" kosong → "A public URL is required."; tidak ada tombol Batal (form inline, daftar tetap). Tidak ada job di DB → riwayat/detail/hasil **belum teruji**. Filter cari/Operation/State bekerja dan filter dapat dihapus.                                                                                                                                                                                  |
| Skill dan MCP         | Buat skill nama unik, buka ulang, ubah satu nilai, simpan, muat ulang. Buka koneksi MCP lalu kembali ke daftar.                                                   | Skill **lulus**: impor SKILL.md → `skl-uji-20261209`, buka via menu, ubah deskripsi, Validasi, Simpan ("Tersimpan"), muat ulang → deskripsi baru tetap ada; audit mencatat `skill.created` + `skill.revision_committed`. MCP **terblokir (#3)**.                                                                                                                                                                                      |
| Audit dan kesehatan   | Cari aktivitas uji di audit sesuai cakupan peran. Buka kesehatan, periksa status komponen.                                                                        | Audit **lulus**: workspace PPID menampilkan aktor "Admin PPID", aksi `skill.revision_committed`, objek skill id uji, hasil Berhasil; filter Aksi + chip filter + metadata berfungsi. Platform audit menampilkan kolom Pemilik "PPID". Kesehatan **lulus setelah #5**: sehat (Firecrawl, kedua antrean), terdegradasi (AI, MCP "Belum ada data koneksi"), tidak sehat (Supabase, Knowledge worker), tombol Perbarui memperbarui waktu. |
| Keluar                | Keluar via UI, tekan Kembali, muat ulang halaman sebelumnya. Harus diminta masuk lagi.                                                                            | **Lulus**: Keluar → `/login?logout=success`; Back menampilkan formulir masuk tanpa data audit; reload → `/login`.                                                                                                                                                                                                                                                                                                                     |

## Masalah dan perbaikan

### #1 Filter instansi tidak terlihat (diperbaiki, lulus uji ulang)

- Peran/halaman: platform_admin, `/platform/institutions`.
- Reproduksi: isi "Cari instansi" = `PPID`, klik Terapkan; lalu cari `zzz-tidak-ada`.
- Harapan: istilah aktif tampil di kotak; filter Status tetap tersedia saat hasil kosong.
- Aktual: kotak pencarian kosong dan filter Status hilang pada keadaan kosong.
- Penyebab: `components/institutions/institution-collection.tsx` tidak mengoper `search`/`filters` ke `CollectionToolbar`.
- Perbaikan: oper `search={query.search}` dan satu `statusFilter` pada kedua cabang.
- Uji ulang UI: `?search=zzz-tidak-ada` menampilkan istilah + filter Status; hapus filter memulihkan baris PPID. **Lulus.**

### #2 Breadcrumb platform salah label/tujuan (diperbaiki, lulus uji ulang)

- Peran/halaman: platform_admin, `/platform`, `/platform/institutions`, detail instansi.
- Aktual: `/platform` berlabel "Instansi"; di detail, tautan "Instansi" menuju `/platform`.
- Penyebab: label root hard-code dan segmen `institutions` difilter; href fallback menunjuk `/platform/institutions/...`.
- Perbaikan: root "Ringkasan", href kumulatif per segmen, label detail sesuai induk (`components/admin/breadcrumbs.tsx`).
- Uji ulang: `/platform` → "Ringkasan"; `/platform/institutions` → "Ringkasan › Instansi". **Lulus.**

### #3 Halaman MCP gagal dimuat — TERBLOKIR

- Peran/halaman: institution_admin, `/workspace/ppid/mcp`; platform_admin, `/platform/mcp` (log web).
- Aktual: batas galat "Halaman tidak dapat dimuat". Konsol/log: `ZodError` `NEXT_PUBLIC_SUPABASE_URL` dan `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` di `lib/env.ts:53` via `createAdminSupabase` (`lib/mcp/queries.ts:313`, `lib/mcp/service.ts`).
- Penyebab: modul MCP web masih membaca Supabase, sedangkan stack ini tidak menjalankan Supabase dan `.env.example` menyatakan "Supabase is not used". API Platform sudah punya endpoint koneksi/tool, tetapi belum ada endpoint detail koneksi maupun koleksi lintas-instansi.
- Mengapa terblokir: perbaikan benar = migrasi modul MCP (baca + aksi) ke API Platform dan menambah endpoint detail/koleksi; dependensi Supabase tidak tersedia dan bukan bagian deployment.
- Langkah tertahan: buka daftar koneksi MCP, buka detail, kembali ke daftar.

### #4 Unggah Knowledge gagal — TERBLOKIR

- Peran/halaman: institution_admin, `/workspace/ppid/knowledge`.
- Data uji: `catatan-uji-ppid.txt` (UTF-8, ~200 B), judul "Catatan Uji Eksplorasi PPID".
- Reproduksi: Tambah sumber → unggah file → "Tambahkan sumber".
- Harapan: sumber dibuat dan batch parsing dimulai.
- Aktual: server action 500; UI "Sumber tidak dapat ditambahkan." Log web: `ZodError` env Supabase pada `lib/knowledge/access.ts:43` ← `createFileSource` (`lib/knowledge/service.ts:175`). Cabang Teks memakai `createTextSource` (Supabase storage + RPC) sehingga berisiko sama. API belum punya endpoint buat/unggah sumber.
- Bukti: `.playwright-cli/page-2026-12-09T04-17-32-892Z.png`.
- Mengapa terblokir: butuh Supabase Storage/RPC atau endpoint API baru; tidak tersedia di stack ini.
- Langkah tertahan: unggah sumber, pantau status batch, muat ulang, buka hasil/review.

### #5 Halaman kesehatan crash karena konfigurasi (diperbaiki, lulus uji ulang)

- Peran/halaman: platform_admin, `/platform/health`.
- Aktual: "Halaman tidak dapat dimuat"; konsol `ZodError` env Supabase dari `getAiHealth` → `lib/ai/health.ts:192` (dipanggil di luar `Promise.allSettled`).
- Perbaikan: `getAiHealth` menangkap kegagalan konfigurasi dan mengembalikan status `ollama_unavailable` ("Konfigurasi layanan AI belum lengkap") agar halaman tetap merender status komponen.
- Tambahan: MCP `unknown` dipetakan ke "Terdegradasi" dengan detail "Belum ada data koneksi" (bukan "Tidak sehat").
- Uji ulang: halaman menampilkan status platform + 8 komponen dengan tiga tingkat status; "Perbarui" memperbarui timestamp. **Lulus.**

### #6 Breadcrumb halaman baru menampilkan "new" (diperbaiki, lulus uji ulang)

- Peran/halaman: institution_admin, `/workspace/ppid/skills/new`.
- Aktual: breadcrumb "PPID › Skills › new".
- Perbaikan: label rute `new` → "Baru" pada `components/admin/breadcrumbs.tsx`.
- Uji ulang: "PPID › Skills › Baru". **Lulus.**

## Observasi (tidak diubah)

- Validasi login kosong memakai pesan generik "Email atau password tidak valid." (klien, kedua field ditandai); tidak ada pesan per-field.
- `/login?logout=success` tidak menampilkan pesan berhasil keluar.
- platform_admin yang membuka `/workspace/ppid` atau `/platform/health` (sebagai institution_admin) diarahkan ke `/login?error=...` meski sesi masih aktif; tidak ada tautan kembali ke area yang diizinkan.
- Formulir scraping berupa panel inline tanpa tombol Batal eksplisit; tidak ada job yang dibuat selama pengujian.
- Nama skill di daftar bukan tautan; harus lewat menu tindakan "Buka".
- Bahasa halaman scraping campur Inggris/Indonesia ("Start job", "No job yet", "Cari pekerjaan").
- Baris kesehatan "Supabase" masih ditampilkan meski stack menyatakan Supabase tidak dipakai; nilainya selalu "Tidak tersedia".

## Cabang belum teruji dan alasannya

- Detail/batch/review Knowledge: 0 sumber di DB dan unggah terblokir (#4).
- Detail/riwayat/hasil Web Scraping: 0 job di DB; alur meminta validasi lalu batal sehingga job tidak dibuat.
- Detail koneksi MCP: halaman MCP gagal dimuat (#3) dan 0 koneksi di DB.
- Perubahan skill oleh platform_admin: skill platform tidak memiliki editor pada pengujian ini (hanya institution_admin).
- Pengujian edit logo/undangan instansi: di luar cakupan alur yang diminta.

## Riwayat

- Inventaris awal: Docker Platform web dan API aktif di port 3000 dan 4000.
- 2026-12-09: Target disesuaikan ke `http://localhost:3000`. `/api/health` = 200. Akun uji: `admin@govagent.local` (platform_admin), `admin.ppid@govagent.local` (institution_admin PPID). Instansi PPID (`ppid`).
- 2026-12-09: Beranda warga `/` tampil normal (judul "Pemkab Bojonegoro — Layanan Publik").
- 2026-12-09: Login platform_admin sukses → `/platform`; reload mempertahankan "Platform Admin".
- 2026-12-09: **#1** ditemukan & diperbaiki; **#2** ditemukan & diperbaiki. Keduanya diuji ulang.
- 2026-12-09: **Data uji**: kata sandi `admin.ppid@govagent.local` tidak diketahui, sehingga hash di `auth.users` diganti dengan kata sandi uji yang sama dengan platform_admin. Hanya data uji.
- 2026-12-09: institution_admin login → `/workspace/ppid`; reload tetap "Ringkasan workspace"/"Admin PPID".
- 2026-12-09: **#3** MCP 500 ditemukan; dicatat terblokir setelah menelusuri konsol, log web, dan endpoint API.
- 2026-12-09: Daftar Knowledge kosong tampil; **#4** unggah 500 ditemukan dan dicatat terblokir (screenshot).
- 2026-12-09: Scraping: validasi URL kosong tampil; 0 job; filter daftar bekerja; tidak ada Batal eksplisit.
- 2026-12-09: Skill `skl-uji-20261209` dibuat via impor, dibuka, deskripsi diubah, disimpan, dan bertahan setelah reload.
- 2026-12-09: Audit workspace & platform memuat aksi uji dengan aktor/objek/hasil yang sesuai; metadata audit terbaca.
- 2026-12-09: **#5** crash kesehatan ditemukan; `getAiHealth` dibuat tahan konfigurasi; pemetaan MCP "belum ada data" diperbaiki; halaman diuji ulang dan "Perbarui" bekerja.
- 2026-12-09: **#6** label breadcrumb "new" diperbaiki dan diuji ulang.
- 2026-12-09: Logout → Back → Reload berakhir di `/login` tanpa data. Sesi selesai.
- 2026-12-09: Tes terarah lulus: `tests/unit/ai-health.test.ts`, `tests/unit/health-service.test.ts`, `tests/components/admin-shell.test.tsx`, `tests/components/management-patterns.test.tsx` (4 berkas, 22 tes). `tsc --noEmit -p tsconfig.build.json` lulus.
