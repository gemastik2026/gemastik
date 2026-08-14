# Dukcapil + DPMPTSP Agent Integration

Tanggal: 2026-08-14  
Mode: aggregate development, menggunakan registry Platform pada environment aktif.

## Hasil live

- Principal dan workspace `dukcapil` serta `dpmptsp` aktif; masing-masing memiliki satu admin instansi sintetis.
- Connection Dukcapil `69da60e5-2685-4300-9860-c66c0dd7232d` sehat pada discovery revision 2.
- Connection DPMPTSP `663bd631-8770-4641-948b-c6bdc0c9d7e6` sehat pada discovery revision 1.
- Agent global memuat 6 Skill terbit:
  - Akta Kelahiran
  - KTP Elektronik
  - Pindah Domisili
  - Rekomendasi Penelitian
  - Izin Reklame
  - Izin Tenaga Kesehatan
- Runtime memuat 18 tool instansi dan seluruh 18 tool berstatus available melalui 2 connection.
- Credential MCP disimpan melalui credential writer Platform; integration/officer token API instansi tidak diberikan kepada Platform.

## Verifikasi

1. `/readyz` kedua MCP server mengembalikan `{"status":"ready"}`.
2. Bootstrap melakukan health check, discovery katalog tepat 9 tool per instansi, publish tiga Skill per instansi, lalu menjalankan postcondition live.
3. Loader agent setelah bootstrap menghasilkan `skillCount: 6`, `toolCount: 18`, `availableTools: 18`, dan `connectionCount: 2`.
4. Regression test memastikan postcondition hanya membandingkan Skill milik instansi yang sedang di-bootstrap ketika Skill instansi lain sudah live.
5. Regression test headless memastikan entrypoint bootstrap tidak lagi menarik runtime navigasi client Next.js.

Endpoint saat ini adalah nama DNS internal Compose dan ditujukan untuk demo lokal. Saat MCP dipublikasikan ke host produksi, jalankan bootstrap ulang dengan endpoint HTTPS instansi dan bearer token produksi yang dirotasi.
