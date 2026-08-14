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

## Konfigurasi penting

Salin `.env.example` ke environment deployment. Isi `DPMPTSP_ADMIN_USERNAME`,
`DPMPTSP_ADMIN_PASSWORD`, `DPMPTSP_SESSION_SECRET`, dan
`DPMPTSP_ADMIN_ORIGINS` dengan nilai deployment; jangan memakai nilai contoh.
Untuk development, `compose.dev.yml` menyediakan default lokal yang hanya
berlaku di mesin pengembang.

## Runbook operasional

- Bootstrap membuat satu admin lokal saat API pertama kali melihat pasangan
  username/password. Ganti password melalui secret deployment lalu buat akun
  pengganti sebelum menonaktifkan akun lama.
- Rotasi `DPMPTSP_SESSION_SECRET` membatalkan seluruh sesi; lakukan setelah
  perubahan personel dan verifikasi login dari origin admin yang diizinkan.
- Jika akun terkunci atau dinonaktifkan, operator database dapat mengaktifkan
  kembali `is_active` tanpa membuka data pengajuan ke publik.
- Probe yang aman hanya `GET /api/health` dan status HTTP dari endpoint admin;
  jangan mencatat cookie, token, payload, atau metadata dokumen ke log.
