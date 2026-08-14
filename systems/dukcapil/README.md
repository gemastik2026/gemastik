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

## Konfigurasi penting

Salin `.env.example` ke environment deployment. Isi `DUKCAPIL_ADMIN_USERNAME`,
`DUKCAPIL_ADMIN_PASSWORD`, `DUKCAPIL_SESSION_SECRET`, dan
`DUKCAPIL_ADMIN_ORIGINS` dengan nilai deployment; jangan memakai nilai contoh.
Untuk development, `compose.dev.yml` menyediakan default lokal yang hanya
berlaku di mesin pengembang.

Endpoint API publik lama (`/api/public/*`, `/api/services/*`, dan
`/api/officer/*`) sengaja tidak terdaftar dan harus mengembalikan 404.

## Runbook operasional

- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Ganti password melalui secret deployment lalu buat akun
  pengganti sebelum menonaktifkan akun lama.
- Rotasi `DUKCAPIL_SESSION_SECRET` membatalkan seluruh sesi; lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Probe yang aman hanya `GET /api/health` dan status HTTP dari endpoint admin;
  jangan mencatat cookie, token, payload, atau metadata dokumen ke log.
