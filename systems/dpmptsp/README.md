# DPMPTSP Bojonegoro

[Gemastik](../../README.md) · [Integrasi Platform](../platform/README.md#integrasi-mcp) · [MCP Apps](../../packages/mcp-apps/README.md)

DPMPTSP melayani rekomendasi penelitian, izin reklame, dan izin tenaga kesehatan.
Tahap OSS untuk izin tenaga kesehatan dilanjutkan di sistem eksternal. Integrasi dengan OSS produksi belum tersedia. Gunakan data sintetis hanya di lingkungan uji.

## Arsitektur

Warga menggunakan Gov-Agent melalui MCP. Petugas meninjau antrean, membuka
dokumen, dan mencatat keputusan melalui API admin dengan sesi cookie HttpOnly.
Setiap perubahan status mencatat alasan dan identitas admin dalam audit.

| Komponen NestJS                | Workspace                      | Port container | Port host pengembangan |
| ------------------------------ | ------------------------------ | -------------- | ---------------------- |
| [API](api/package.json)        | `@gemastik/dpmptsp-api`        | 8000           | 8200                   |
| [MCP](mcp-server/package.json) | `@gemastik/dpmptsp-mcp-server` | 8201           | 8201                   |

## Mulai cepat

Untuk pengembangan mandiri, salin [.env.example](.env.example) ke
`systems/dpmptsp/.env` bila belum tersedia. Isi konfigurasi di bawah
dan jalankan dari root repositori.

```sh
npm run dev:dpmptsp
```

Periksa [health API](http://localhost:8200/api/health),
[health MCP](http://localhost:8201/healthz), dan
[kesiapan MCP](http://localhost:8201/readyz). Ketiganya harus merespons HTTP 200.

## Konfigurasi dan integrasi

Gunakan awalan `DPMPTSP_` untuk setiap variabel dalam tabel.

| Variabel setelah awalan                            | Fungsi                              |
| -------------------------------------------------- | ----------------------------------- |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`                 | Bootstrap admin pertama             |
| `SESSION_SECRET`, `ADMIN_ORIGINS`                  | Autentikasi sesi dan origin admin   |
| `DATABASE_URL`                                     | Lokasi database SQLite              |
| `MCP_ACCESS_TOKEN`, `MCP_ACCESS_TOKEN_NEXT`        | Token Platform dan rotasi           |
| `MCP_ALLOWED_ORIGINS`, `MCP_RATE_LIMIT_PER_MINUTE` | Origin dan batas permintaan MCP     |
| `INTEGRATION_TOKEN`                                | Akses dari server MCP ke API privat |

Gunakan secret sesi dan token berbeda dengan panjang minimal 32 karakter.
Server MCP mengakses API melalui `DPMPTSP_API_INTERNAL_URL`.
Saat discovery, cocokkan hasil `tools/list` dengan [kontrak DPMPTSP](contracts/contract.json).
Jangan mengirim token integrasi ke browser atau Platform. Akses warga
menggunakan `/mcp`. Rute `/api/public/*`, `/api/services/*`, dan
`/api/officer/*` harus mengembalikan 404.

## Penyimpanan dan migrasi

API memakai SQLite melalui TypeORM dengan `synchronize: false`. Volume
`dpmptsp_data:/data` menyimpan `dpmptsp.db` dan dokumen privat.
`DPMPTSP_DATABASE_URL` menerima URL seperti `sqlite:////data/dpmptsp.db`
atau path berkas biasa.

Migrasi TypeORM berjalan otomatis saat startup. Untuk migrasi manual,
arahkan konfigurasi host ke database tujuan. Pilih salah satu perintah.

```bash
# Dari kode sumber
npm run migration:run --workspace @gemastik/dpmptsp-api
# Dari hasil build
npm run migration:run:prod --workspace @gemastik/dpmptsp-api
```

Periksa hasil migrasi pada database uji.

- Database kosong memuat `dpmptsp_applications`,
  `dpmptsp_application_events`, `dpmptsp_admin_users`, indeks, dan tabel
  `dpmptsp_migrations`.
- Database lama tetap kompatibel. Kolom `nik` ditambahkan dan diisi ulang dari
  payload bila memungkinkan. Kolom audit `actor_admin_id` ditambahkan bila
  belum ada. Kolom `verification_code` lama dilepas setelah data dipertahankan.
- Migrasi hanya menyentuh tabel berawalan `dpmptsp_`.
- Menjalankan startup dua kali tidak membuat data ganda. Tiket, histori event,
  akun admin, dan dokumen lama tetap dapat dibaca.

Untuk verifikasi pemutakhiran, hentikan container, salin volume
`dpmptsp_data`, jalankan startup dua kali, lalu bandingkan jumlah tiket, event,
akun, dan berkas. Jangan menghapus volume sebelum salinan cadangan diverifikasi.

## Pengujian dan verifikasi

Siapkan [dependensi](../../CONTRIBUTING.md) dan gunakan database uji terpisah.

```sh
npm test --workspace @gemastik/dpmptsp-api
npm test --workspace @gemastik/dpmptsp-mcp-server
npm run test:instansi-cross-plane
```

Suite API mencakup login akun bcrypt yang sudah ada, otorisasi
admin dan token integrasi, pencarian status per tiket/NIK, unggah dan unduh
dokumen, keputusan beserta identitas admin dalam audit, rute publik lama yang tetap 404, serta
migrasi database kosong dan salinan fixture SQLite lama. Fixture lama berada di
[direktori fixture pengujian](api/test/fixtures/).

## Produksi

Siapkan kredensial khusus deployment, origin HTTPS, dan volume persisten.
Cadangkan `/data` sebelum migrasi. Pastikan fixture dan akun uji tidak aktif.
Jalankan `npm run up:dpmptsp` dari root repositori. Periksa status container
dan `/readyz` melalui jaringan privat. Hanya publikasikan endpoint MCP
melalui ingress HTTPS untuk klien yang diizinkan.

## Operasional

- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Akun lama dengan hash bcrypt tetap dapat login. Bootstrap
  tidak menimpa akun yang sudah ada. Perubahan secret bootstrap tidak mengganti kata sandi akun lama.
- Rotasi `DPMPTSP_SESSION_SECRET` membatalkan seluruh sesi. Lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Untuk rotasi, isi `DPMPTSP_MCP_ACCESS_TOKEN_NEXT`, deploy ulang,
  lalu perbarui kredensial di Platform. Setelah health dan discovery berhasil,
  promosikan token baru ke `DPMPTSP_MCP_ACCESS_TOKEN`, kosongkan nilai
  `NEXT`, deploy ulang, dan pastikan token lama mendapat 401.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Probe yang aman hanya `GET /api/health`, `GET /healthz`, dan `GET /readyz`.
  Jangan mencatat cookie, token, payload, atau metadata dokumen ke log.
- Batas percobaan login per menit diatur
  `DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE`. Batas permintaan MCP diatur
  `DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE`.
- Saat shutdown, MCP berhenti menerima sesi baru, menunggu permintaan yang
  sedang berjalan, lalu menutup seluruh sesi transport sebelum container
  berhenti (`StopGracePeriod` 30 detik).
