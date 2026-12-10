# Sistem Dukcapil Bojonegoro — Admin internal

Sistem ini memakai data sintetis untuk tiga alur prioritas: Akta Kelahiran,
KTP Elektronik, dan Pindah Domisili. Tidak ada portal publik atau layar warga.

Warga berinteraksi melalui MCP. MCP memanggil API Dukcapil memakai token
integrasi server-ke-server; browser tidak pernah menerima token tersebut.
Petugas memakai workspace admin internal dengan sesi cookie HttpOnly untuk
meninjau antrean, melihat detail yang terotorisasi, dan mencatat keputusan.

Status layanan yang didukung: `submitted`, `under_review`, `approved`, dan
`rejected`. Setiap perubahan status wajib memiliki alasan dan actor admin pada
audit event. Tidak ada koneksi ke SIAK produksi.

API dan MCP server adalah aplikasi NestJS 11 di npm workspace yang sama:

| Workspace                     | Paket                           | Port            |
| ----------------------------- | ------------------------------- | --------------- |
| `systems/dukcapil/api`        | `@gemastik/dukcapil-api`        | 8000 (internal) |
| `systems/dukcapil/mcp-server` | `@gemastik/dukcapil-mcp-server` | 8101            |
| `systems/dukcapil/web`        | `@gemastik/dukcapil-web`        | 8080 (nginx)    |

## Penyimpanan

- SQLite melalui TypeORM dan driver `better-sqlite3`.
- `DUKCAPIL_DATABASE_URL` memakai format lama, misalnya
  `sqlite:////data/dukcapil.db`. Nilai `DATABASE_URL` masih diterima sebagai
  fallback.
- Dokumen disimpan di volume lokal `DUKCAPIL_DOCUMENT_STORAGE_DIR`
  (`/data/documents` pada Compose produksi). Tidak ada akses langsung ke
  dokumen dari klien; unduhan melewati sesi admin.
- Migrasi TypeORM berjalan otomatis saat API start dan dapat dijalankan terpisah
  dengan `npm run migration:run --workspace @gemastik/dukcapil-api`.
  Migrasi bersifat aditif dan idempoten sehingga database kosong maupun database
  lama (sebelum `actor_admin_id`) dapat dinaikkan tanpa menghapus pengajuan,
  audit event, atau berkas.

## Menjalankan secara lokal

```bash
cp systems/dukcapil/.env.example systems/dukcapil/.env
npm run dev:dukcapil
```

Atau jalankan API/MCP langsung dari workspace setelah `npm install`:

```bash
npm run dev --workspace @gemastik/dukcapil-api
npm run dev --workspace @gemastik/dukcapil-mcp-server
```

API memakai `DUKCAPIL_DATABASE_URL`, `DUKCAPIL_INTEGRATION_TOKEN`,
`DUKCAPIL_ADMIN_USERNAME`, `DUKCAPIL_ADMIN_PASSWORD`,
`DUKCAPIL_SESSION_SECRET`, dan `DUKCAPIL_ADMIN_ORIGINS`. MCP memakai
`DUKCAPIL_MCP_ACCESS_TOKEN`, `DUKCAPIL_MCP_ACCESS_TOKEN_NEXT` untuk rotasi,
`DUKCAPIL_MCP_ALLOWED_ORIGINS`, `DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE`, serta
`DUKCAPIL_API_INTERNAL_URL` dan `DUKCAPIL_INTEGRATION_TOKEN`.

Probe: `GET /api/health` untuk API, `GET /healthz` dan `GET /readyz` untuk MCP.

## Konfigurasi penting

Salin `.env.example` ke environment deployment. Isi `DUKCAPIL_ADMIN_USERNAME`,
`DUKCAPIL_ADMIN_PASSWORD`, `DUKCAPIL_SESSION_SECRET`, dan
`DUKCAPIL_ADMIN_ORIGINS` dengan nilai deployment; jangan memakai nilai contoh.
Untuk development, `compose.dev.yml` menyediakan default lokal yang hanya
berlaku di mesin pengembang.

Endpoint API publik lama (`/api/public/*`, `/api/services/*`, dan
`/api/officer/*`) sengaja tidak terdaftar dan harus mengembalikan 404.

## Runbook operasional

- Migrasi berjalan sebelum API melayani permintaan. Tetap buat salinan volume
  `/data` sebelum memindahkan database produksi.
- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Token sesi memakai HS256 dengan `sub` dan `exp`; hash
  password tetap bcrypt sehingga akun lama dapat login setelah migrasi.
- Rotasi `DUKCAPIL_SESSION_SECRET` membatalkan seluruh sesi; lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Rotasi token MCP dengan mengisi `DUKCAPIL_MCP_ACCESS_TOKEN_NEXT`, deploy, lalu
  pindahkan nilai tersebut ke `DUKCAPIL_MCP_ACCESS_TOKEN` dan kosongkan `NEXT`.
- Probe yang aman hanya `GET /api/health`, `GET /healthz`, `GET /readyz`, dan
  status HTTP dari endpoint admin; jangan mencatat cookie, token, payload, atau
  metadata dokumen ke log.
