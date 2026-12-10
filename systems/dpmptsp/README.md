# Sistem DPMPTSP Bojonegoro — Admin internal

Sistem ini memakai data sintetis untuk Rekomendasi Penelitian, Izin Reklame,
dan Izin Tenaga Kesehatan. Tidak ada portal publik atau layar pemohon.

Warga berinteraksi melalui MCP. MCP memanggil API DPMPTSP memakai token
integrasi server-ke-server; browser tidak pernah menerima token tersebut.
Petugas memakai workspace admin internal dengan sesi cookie HttpOnly untuk
meninjau antrean, melihat detail yang terotorisasi, dan mencatat keputusan.

Setiap perubahan status wajib memiliki alasan dan actor admin pada audit event.
Endpoint API publik lama (`/api/public/*`, `/api/services/*`, dan
`/api/officer/*`) sengaja tidak terdaftar dan harus mengembalikan 404.

Untuk Izin Tenaga Kesehatan, tahap OSS atau sistem nasional adalah handoff
eksternal yang dinyatakan eksplisit. Sistem ini tidak mengklaim tahap tersebut
berhasil dan tidak terhubung ke OSS produksi.

## Arsitektur

- `systems/dpmptsp/api` — API NestJS 11 dengan TypeORM dan driver
  `better-sqlite3`. `AppModule` memuat modul autentikasi admin, pengajuan dan
  dokumen, integrasi, kesehatan, serta migrasi eksplisit. `synchronize` selalu
  `false`.
- `systems/dpmptsp/mcp-server` — server MCP NestJS 11. Endpoint `/mcp`,
  `/healthz`, dan `/readyz` berada pada controller; klien API, registrasi tool,
  dan sesi Streamable HTTP berada pada provider terpisah.
- `systems/dpmptsp/web` — workspace admin React. Kontrak HTTP tetap sama.
- Dokumen disimpan pada volume lokal `dpmptsp_data:/data`; metadata dan seluruh
  keputusan disimpan pada SQLite `dpmptsp.db` di volume yang sama.

## Konfigurasi penting

Salin `.env.example` ke environment deployment. Isi `DPMPTSP_ADMIN_USERNAME`,
`DPMPTSP_ADMIN_PASSWORD`, `DPMPTSP_SESSION_SECRET`, dan
`DPMPTSP_ADMIN_ORIGINS` dengan nilai deployment; jangan memakai nilai contoh.
Untuk development, `compose.dev.yml` menyediakan default lokal yang hanya
berlaku di mesin pengembang.

`DPMPTSP_DATABASE_URL` boleh memakai URL SQLAlchemy lama
(`sqlite:////data/dpmptsp.db`) atau path file biasa. Keduanya diterjemahkan ke
file SQLite yang sama, sehingga volume Compose yang sudah ada tetap dipakai
tanpa salinan data baru.

## Migrasi dan startup

Migrasi TypeORM berjalan otomatis saat startup dan dapat dijalankan manual:

```bash
npm run migration:run --workspace @gemastik/dpmptsp-api
npm run migration:run:prod --workspace @gemastik/dpmptsp-api
```

Aturan migrasi:

- Database kosong dibuat lengkap: `dpmptsp_applications`,
  `dpmptsp_application_events`, `dpmptsp_admin_users`, indeks, dan tabel
  `dpmptsp_migrations`.
- Database lama tetap kompatibel. Kolom `nik` ditambahkan dan diisi ulang dari
  payload bila memungkinkan; kolom audit `actor_admin_id` ditambahkan bila
  belum ada; kolom `verification_code` lama dilepas setelah data dipertahankan.
- Migrasi hanya menyentuh tabel berawalan `dpmptsp_`; tabel Dukcapil, platform,
  atau tabel lain tidak diubah.
- Menjalankan startup dua kali tidak membuat data ganda. Tiket, histori event,
  akun admin, dan dokumen lama tetap dapat dibaca.

Untuk verifikasi pemutakhiran, berhentikan container, salin volume
`dpmptsp_data`, jalankan startup dua kali, lalu bandingkan jumlah tiket, event,
akun, dan berkas. Jangan menghapus volume sebelum salinan cadangan diverifikasi.

## Pengujian dan pemeriksaan

```bash
npm run lint --workspace @gemastik/dpmptsp-api
npm run typecheck --workspace @gemastik/dpmptsp-api
npm run test --workspace @gemastik/dpmptsp-api
npm run build --workspace @gemastik/dpmptsp-api

npm run lint --workspace @gemastik/dpmptsp-mcp-server
npm run typecheck --workspace @gemastik/dpmptsp-mcp-server
npm run test --workspace @gemastik/dpmptsp-mcp-server
npm run build --workspace @gemastik/dpmptsp-mcp-server

npm run test --workspace @gemastik/dpmptsp-web
npm run build --workspace @gemastik/dpmptsp-web
```

Suite API memuat skenario lama: login akun bcrypt yang sudah ada, otorisasi
admin dan token integrasi, pencarian status per tiket/NIK, unggah dan unduh
dokumen, keputusan beserta audit actor, rute publik lama yang tetap 404, serta
migrasi database kosong dan salinan fixture SQLite lama. Fixture lama berada di
`systems/dpmptsp/api/test/fixtures/`.

## Runbook operasional

- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Akun lama dengan hash bcrypt tetap dapat login; bootstrap
  tidak menimpa akun yang sudah ada. Ganti password melalui secret deployment
  lalu buat akun pengganti sebelum menonaktifkan akun lama.
- Rotasi `DPMPTSP_SESSION_SECRET` membatalkan seluruh sesi; lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Rotasi bearer MCP dilakukan tanpa memutus klien: isi
  `DPMPTSP_MCP_ACCESS_TOKEN_NEXT`, deploy, pindahkan klien ke token baru, lalu
  tukar token lama dan baru dan deploy ulang.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Probe yang aman hanya `GET /api/health`, `GET /healthz`, dan `GET /readyz`;
  jangan mencatat cookie, token, payload, atau metadata dokumen ke log.
- Batas percobaan login per menit diatur
  `DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE`; batas permintaan MCP diatur
  `DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE`.
- Saat shutdown, MCP berhenti menerima sesi baru, menunggu permintaan yang
  sedang berjalan, lalu menutup seluruh sesi transport sebelum container
  berhenti (`StopGracePeriod` 30 detik).

## Compose

```bash
# development DPMPTSP
npm run dev:dpmptsp

# produksi DPMPTSP
npm run up:dpmptsp
```

Nama layanan, port (`8000`, `8201`, `8080`), variabel konfigurasi, dan volume
`dpmptsp_data:/data` dipertahankan. Healthcheck API memakai `node` untuk
memanggil `/api/health`; MCP memakai `/readyz`.
