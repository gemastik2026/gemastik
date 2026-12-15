# Gemastik — Gov-Agent untuk layanan publik Bojonegoro

Gov-Agent membantu warga mencari informasi, mengisi formulir, dan melacak pengajuan
melalui percakapan. Platform menghubungkan warga dengan PPID, Dukcapil, dan
DPMPTSP melalui Model Context Protocol (MCP). PPID juga menyediakan portal publik.

## Peta sistem

| Sistem                                  | Tanggung jawab                                                      |
| --------------------------------------- | ------------------------------------------------------------------- |
| [Platform](systems/platform/README.md)  | Percakapan Gov-Agent, Knowledge, Skill, dan administrasi instansi   |
| [AI Plane](systems/ai-plane/README.md)  | Inferensi, ekstraksi dokumen, pencarian, dan pengambilan konten web |
| [PPID](systems/ppid/README.md)          | Permohonan informasi, keberatan, dan arsip publik                   |
| [Dukcapil](systems/dukcapil/README.md)  | Akta kelahiran, KTP elektronik, dan pindah domisili                 |
| [DPMPTSP](systems/dpmptsp/README.md)    | Rekomendasi penelitian, izin reklame, dan izin tenaga kesehatan     |
| [MCP Apps](packages/mcp-apps/README.md) | Komponen formulir, pencarian, dan status yang dipakai bersama       |

## Arsitektur

```mermaid
flowchart LR
  warga[Warga] --> web[Platform web]
  web --> api[Platform API]
  api --> ai[AI Plane]
  api --> mcp[Koneksi MCP]
  mcp --> ppid[PPID]
  mcp --> duk[Dukcapil]
  mcp --> dpm[DPMPTSP]
  warga --> portal[Portal PPID]
  portal --> ppid
```

Setiap instansi mengelola server MCP, API, basis data, dan dokumennya sendiri.
Platform menyimpan kredensial MCP secara terenkripsi. Token integrasi untuk
mengakses API privat tetap di instansi. Jika satu koneksi gagal, periksa
kesehatannya sebelum menyimpulkan bahwa pengajuan tidak ditemukan.

[Compose gabungan](compose.yml) menjalankan Platform dan ketiga instansi.
AI Plane berjalan terpisah di `ai-server` bersama [modul Firecrawl](systems/ai-plane/compose.firecrawl.yml).

## Mulai cepat untuk pengembangan

Jalankan perintah dari root repositori. Siapkan Git, Node.js 22.x dan npm 10.x
sesuai [package.json](package.json), Docker dengan Compose yang mendukung
`include` dan `!override`, serta OpenSSH untuk koneksi AI.

1. Untuk instalasi baru, salin [.env.example](.env.example) ke `.env`.
   Pertahankan konfigurasi lokal yang sudah ada. Isi kredensial database,
   penyimpanan, admin, token instansi, dan kunci Platform dengan nilai khusus
   pengembangan. Cocokkan token dan kunci penandatanganan dengan operator AI Plane.
2. Jalankan [tunnel AI Plane](systems/ai-plane/README.md#tunnel-ssh) di terminal
   pertama dan biarkan tetap terbuka.

   ```sh
   npm run ai:tunnel
   ```

3. Di terminal kedua, periksa konfigurasi lalu jalankan layanan.

   ```sh
   docker compose -f compose.yml -f compose.dev.yml --env-file .env config -q
   npm run dev
   ```

4. Buka [Gov-Agent](http://localhost:3000) atau [portal PPID](http://localhost:5173).
   Gunakan `localhost` agar origin cocok dengan konfigurasi lokal.
   Untuk menghubungkan layanan warga, ikuti [konfigurasi MCP](systems/platform/README.md#integrasi-mcp).

## Verifikasi lokal

Periksa URL berikut dari host setelah layanan siap. Port mengikuti nilai bawaan
pengembangan. Respons yang diharapkan adalah HTTP 200.

| Layanan              | Pemeriksaan                                                                   |
| -------------------- | ----------------------------------------------------------------------------- |
| Platform melalui web | <http://localhost:3000/api/health>                                            |
| PPID                 | [API](http://localhost:8000/api/health) · [MCP](http://localhost:8001/readyz) |
| Dukcapil             | [API](http://localhost:8100/api/health) · [MCP](http://localhost:8101/readyz) |
| DPMPTSP              | [API](http://localhost:8200/api/health) · [MCP](http://localhost:8201/readyz) |

Jika suatu layanan belum siap, lihat status container dari terminal lain.
Jika API sehat tetapi koneksi ke port MCP ditolak, pastikan server MCP
instansi tersebut ikut berjalan. Periksa log layanan yang bermasalah,
misalnya `ppid-mcp-server` untuk PPID.

```sh
docker compose -f compose.yml -f compose.dev.yml --env-file .env ps -a
docker compose -f compose.yml -f compose.dev.yml --env-file .env logs --tail 50 ppid-mcp-server
```

Hentikan sesi `npm run dev` dan tunnel dengan `Ctrl+C` di terminal masing-masing.
Volume data tetap tersimpan.

## Menjalankan satu sistem

Salin `.env.example` di direktori sistem yang dipilih ke `.env` di direktori
yang sama, lalu ikuti README sistem tersebut. Hindari menjalankan dua stack
yang memakai port host yang sama.

| Sistem   | Pengembangan mandiri   |
| -------- | ---------------------- |
| Platform | `npm run dev:platform` |
| PPID     | `npm run dev:ppid`     |
| Dukcapil | `npm run dev:dukcapil` |
| DPMPTSP  | `npm run dev:dpmptsp`  |

Untuk AI Plane, ikuti [persiapan host](systems/ai-plane/README.md#persiapan-host).

## Produksi

Gunakan konfigurasi terpisah, secret unik, HTTPS, dan origin yang sesuai.
Fixture serta akun dan data uji dilarang di produksi. Jangan sertakan
`compose.dev.yml`. Periksa batas integrasi tiap instansi sebelum membuka akses.

**Batasan rilis** — `npm run up` dan `npm run up:platform` masih memilih
target development untuk `platform-web`. Ikuti [pemeriksaan rilis Platform](systems/platform/README.md#produksi)
sebelum menggunakan stack tersebut untuk produksi.

## Berkontribusi

Lihat [panduan kontribusi](CONTRIBUTING.md) untuk instalasi dependensi,
pemeriksaan kode, pengujian lintas layanan, dan validasi dokumentasi.
