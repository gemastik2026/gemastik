# Bukti E2E status NIK agentic dan pagination

Tanggal: 2026-08-15 (Asia/Jakarta)

Semua data pada bukti ini adalah fixture sintetis. Nilai NIK sengaja tidak disalin ke dokumen tool-call; NIK hanya diketik pada input browser untuk membuktikan alur pengguna.

## Yang terbukti

- Warga dapat memulai chat biasa dengan NIK saat nomor tiket lupa.
- Model tetap memilih tool MCP melalui `toolChoice: "auto"`; platform tidak mengubah permintaan status menjadi route deterministik.
- Hasil lookup NIK berbentuk envelope halaman, diurutkan terbaru lebih dahulu, lima item per halaman, lalu dapat dilanjutkan dengan pesan “Tampilkan halaman berikutnya.”.
- Jawaban assistant hanya memproyeksikan nomor tiket, layanan, status, dan waktu aman. NIK, event privat, dan kode verifikasi tidak ditampilkan.
- Jika model melewatkan tool pada permintaan lanjutan, platform hanya melakukan recovery ke MCP yang cocok dengan riwayat institusi sebelumnya lalu meng-grounding jawaban pada envelope tepercaya. Ini adalah guardrail integritas, bukan pemilihan status deterministik pada turn normal.

## Artefak Playwright CLI

| Instansi | Halaman | Screenshot | Snapshot DOM |
| --- | ---: | --- | --- |
| PPID | 1 | [ppid-page-1.png](./ppid-page-1.png) | [ppid-page-1.yaml](./ppid-page-1.yaml) |
| PPID | 2 | [ppid-page-2.png](./ppid-page-2.png) | [ppid-page-2.yaml](./ppid-page-2.yaml) |
| Dukcapil | 1 | [dukcapil-page-1.png](./dukcapil-page-1.png) | [dukcapil-page-1.yaml](./dukcapil-page-1.yaml) |
| Dukcapil | 2 | [dukcapil-page-2.png](./dukcapil-page-2.png) | [dukcapil-page-2.yaml](./dukcapil-page-2.yaml) |
| DPMPTSP | 1 | [dpmptsp-page-1.png](./dpmptsp-page-1.png) | [dpmptsp-page-1.yaml](./dpmptsp-page-1.yaml) |
| DPMPTSP | 2 | [dpmptsp-page-2.png](./dpmptsp-page-2.png) | [dpmptsp-page-2.yaml](./dpmptsp-page-2.yaml) |

Setiap snapshot halaman memuat pesan pengguna dengan NIK sintetis dan jawaban assistant yang tidak mengulang NIK. Snapshot halaman kedua juga mempertahankan riwayat halaman pertama sehingga urutan dan kelanjutan dapat diperiksa langsung.

## Ringkasan output tool tepercaya

Ringkasan request/response yang aman dan sudah direduksi tersedia di:

- [ppid-tool-calls.json](./ppid-tool-calls.json)
- [dukcapil-tool-calls.json](./dukcapil-tool-calls.json)
- [dpmptsp-tool-calls.json](./dpmptsp-tool-calls.json)

Ketiga instansi mengembalikan `total_items: 6`, `total_pages: 2`, `page_size: 5`, dengan lima tiket pada halaman pertama dan satu tiket pada halaman kedua. Hasil MCP/API yang diperiksa tidak memuat field `nik` atau `verification_code`.

## Pemeriksaan browser

Alur dijalankan dengan `playwright-cli`: buka `http://localhost:3000`, kirim permintaan NIK, tunggu respons agent, simpan snapshot/screenshot halaman pertama, kirim “Tampilkan halaman berikutnya.”, lalu simpan halaman kedua.

- PPID: 0 console error, 3 warning.
- Dukcapil: 0 console error, 3 warning pada halaman pertama; 0 error, 4 warning setelah halaman kedua.
- DPMPTSP: 0 console error, 3 warning pada halaman pertama; 0 error, 4 warning setelah halaman kedua.

Warning hanya berasal dari React DevTools dan preload font Next.js; tidak ada error aplikasi pada flow.
