# Dukcapil Bojonegoro

[Gemastik](../../README.md) · [Integrasi Platform](../platform/README.md#integrasi-mcp) · [MCP Apps](../../packages/mcp-apps/README.md)

Dukcapil melayani akta kelahiran, KTP elektronik, dan pindah domisili.
Integrasi dengan SIAK produksi belum tersedia. Gunakan data sintetis hanya di lingkungan uji.

## Arsitektur

Warga menggunakan Gov-Agent melalui MCP. Petugas meninjau antrean, membuka
dokumen, dan mencatat keputusan melalui API admin dengan sesi cookie HttpOnly.
Setiap perubahan status mencatat alasan dan identitas admin dalam audit.
Status pengajuan mencakup `submitted`, `under_review`, `approved`, dan `rejected`.

| Komponen NestJS                | Workspace                       | Port container | Port host pengembangan |
| ------------------------------ | ------------------------------- | -------------- | ---------------------- |
| [API](api/package.json)        | `@gemastik/dukcapil-api`        | 8000           | 8100                   |
| [MCP](mcp-server/package.json) | `@gemastik/dukcapil-mcp-server` | 8101           | 8101                   |

## Mulai cepat

Untuk pengembangan mandiri, salin [.env.example](.env.example) ke
`systems/dukcapil/.env` bila belum tersedia. Isi konfigurasi di bawah
dan jalankan dari root repositori.

```sh
npm run dev:dukcapil
```

Periksa [health API](http://localhost:8100/api/health),
[health MCP](http://localhost:8101/healthz), dan
[kesiapan MCP](http://localhost:8101/readyz). Ketiganya harus merespons HTTP 200.

## Konfigurasi dan integrasi

Gunakan awalan `DUKCAPIL_` untuk setiap variabel dalam tabel.

| Variabel setelah awalan                            | Fungsi                              |
| -------------------------------------------------- | ----------------------------------- |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`                 | Bootstrap admin pertama             |
| `SESSION_SECRET`, `ADMIN_ORIGINS`                  | Autentikasi sesi dan origin admin   |
| `DATABASE_URL`                                     | Lokasi database SQLite              |
| `MCP_ACCESS_TOKEN`, `MCP_ACCESS_TOKEN_NEXT`        | Token Platform dan rotasi           |
| `MCP_ALLOWED_ORIGINS`, `MCP_RATE_LIMIT_PER_MINUTE` | Origin dan batas permintaan MCP     |
| `INTEGRATION_TOKEN`                                | Akses dari server MCP ke API privat |

Gunakan secret sesi dan token berbeda dengan panjang minimal 32 karakter.
Server MCP mengakses API melalui `DUKCAPIL_API_INTERNAL_URL`.
Saat discovery, cocokkan hasil `tools/list` dengan [kontrak Dukcapil](contracts/contract.json).
Jangan mengirim token integrasi ke browser atau Platform. Akses warga
menggunakan `/mcp`. Rute `/api/public/*`, `/api/services/*`, dan
`/api/officer/*` harus mengembalikan 404.

## Penyimpanan dan migrasi

- SQLite melalui TypeORM dan driver `better-sqlite3`.
- `DUKCAPIL_DATABASE_URL` memakai format lama, misalnya
  `sqlite:////data/dukcapil.db`. Nilai `DATABASE_URL` masih diterima sebagai
  fallback.
- Dokumen disimpan di volume lokal `DUKCAPIL_DOCUMENT_STORAGE_DIR`
  (`/data/documents` pada Compose produksi). Tidak ada akses langsung ke
  dokumen dari klien. Unduhan melewati sesi admin.
- Migrasi TypeORM berjalan otomatis saat API start dan dapat dijalankan terpisah
  dengan `npm run migration:run --workspace @gemastik/dukcapil-api`.
  Migrasi bersifat aditif dan idempoten sehingga database kosong maupun database
  lama (sebelum `actor_admin_id`) dapat dinaikkan tanpa menghapus pengajuan,
  audit event, atau berkas.

## Pengujian dan verifikasi

Siapkan [dependensi](../../CONTRIBUTING.md) dan gunakan database uji terpisah.

```sh
npm test --workspace @gemastik/dukcapil-api
npm test --workspace @gemastik/dukcapil-mcp-server
npm run test:instansi-cross-plane
```

Uji lintas layanan memeriksa pembuatan dan pelacakan pengajuan, idempotensi,
serta isolasi database Dukcapil dan DPMPTSP.

## Produksi

Siapkan kredensial khusus deployment, origin HTTPS, dan volume persisten.
Cadangkan `/data` sebelum migrasi. Pastikan fixture dan akun uji tidak aktif.
Jalankan `npm run up:dukcapil` dari root repositori. Periksa status container
dan `/readyz` melalui jaringan privat. Hanya publikasikan endpoint MCP
melalui ingress HTTPS untuk klien yang diizinkan.

## Operasional

- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Token sesi memakai HS256 dengan `sub` dan `exp`. Hash
  password tetap bcrypt sehingga akun lama dapat login setelah migrasi.
- Rotasi `DUKCAPIL_SESSION_SECRET` membatalkan seluruh sesi. Lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Untuk rotasi, isi `DUKCAPIL_MCP_ACCESS_TOKEN_NEXT`, deploy ulang,
  lalu perbarui kredensial di Platform. Setelah health dan discovery berhasil,
  promosikan token baru ke `DUKCAPIL_MCP_ACCESS_TOKEN`, kosongkan nilai
  `NEXT`, deploy ulang, dan pastikan token lama mendapat 401.
- Probe yang aman hanya `GET /api/health`, `GET /healthz`, `GET /readyz`, dan
  status HTTP dari endpoint admin. Jangan mencatat cookie, token, payload, atau
  metadata dokumen ke log.
