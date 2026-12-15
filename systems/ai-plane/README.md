# AI Plane

[Gemastik](../../README.md) · [Platform](../platform/README.md)

AI Plane berjalan mandiri di `ai-server`. Pengembang Platform cukup membuka
[tunnel SSH](#tunnel-ssh). Bagian persiapan host hingga deployment
ditujukan kepada operator host AI.

## Arsitektur

| Komponen                                   | Peran                                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `lightrag-adapter` dan `lightrag-postgres` | API pencarian, pengelolaan indeks, dan penyimpanan                            |
| `mineru-api` dan `ai-inference`            | Ekstraksi dokumen dan inferensi GPU                                           |
| [Firecrawl](compose.firecrawl.yml)         | API, Playwright, PostgreSQL, RabbitMQ, dan Redis untuk pengambilan konten web |
| Ollama                                     | Layanan model di host, dikelola di luar Compose                               |

## Tunnel SSH

Dari root repositori di mesin pengembangan, pastikan alias SSH `ai-server`
bisa digunakan dalam mode batch. Jalankan di terminal tersendiri sebelum
memulai Platform.

```sh
npm run ai:tunnel
```

| Layanan   | Host pengembangan | Loopback server AI | Cek dari host                                   |
| --------- | ----------------- | ------------------ | ----------------------------------------------- |
| LightRAG  | `127.0.0.1:19621` | `127.0.0.1:9621`   | [Health](http://127.0.0.1:19621/health)         |
| Firecrawl | `127.0.0.1:13002` | `127.0.0.1:3002`   | [API](http://127.0.0.1:13002/)                  |
| Ollama    | `127.0.0.1:21434` | `127.0.0.1:11434`  | [Daftar model](http://127.0.0.1:21434/api/tags) |

Container Platform memakai `host.docker.internal` dengan port pengembangan
di atas. Proses di host memakai `127.0.0.1`. Periksa ketiga URL dari terminal
lain. Jika SSH keluar, periksa alias, akses noninteraktif, dan konflik port.
Perintah menggunakan `ExitOnForwardFailure` dan keepalive. Jalankan ulang
setelah koneksi terputus. Jangan membuka port ke jaringan publik.

## Persiapan host

Jalankan bagian ini di host AI dari root repositori. Gunakan Docker Compose
dengan dukungan GPU dan Python 3.13.x untuk perkakas Python.
Siapkan GPU NVIDIA pada perangkat `1` sesuai [Compose](compose.yml).
Sediakan snapshot `bge-reranker-v2-m3` dan pipeline MinerU di bawah
`${AI_PLANE_HOME}/data/models/` sesuai [daftar model](models.lock.json).
Pastikan Ollama dapat dijangkau dari container melalui `AI_PLANE_OLLAMA_URL`.

Siapkan model pada host Ollama. Alias `gemma4:26b` harus menunjuk ke varian MTP.

```sh
ollama pull gemma4:26b-a4b-it-mtp-q4_K_M
ollama cp gemma4:26b-a4b-it-mtp-q4_K_M gemma4:26b
ollama pull bge-m3
```

## Konfigurasi

Untuk instalasi baru, salin [.env.example](.env.example) ke `systems/ai-plane/.env`.
Gunakan secret khusus host dan batasi akses berkas tersebut.

| Variabel                        | Keterangan                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `AI_PLANE_HOME`                 | Direktori absolut untuk model, slot indeks, dan data Firecrawl. Pastikan UID dan GID layanan dapat menulis di sini. |
| `AI_PLANE_RELEASE_SHA`          | Commit rilis 40 karakter yang dipakai sebagai tag image dan argumen build.                                          |
| `AI_PLANE_UID` / `AI_PLANE_GID` | UID dan GID host yang menjalankan container. Isi dengan output `id -u` dan `id -g`.                                 |
| `AI_PLANE_INDEX_SLOT`           | Slot index aktif, mis. `default`.                                                                                   |
| `AI_PLANE_OLLAMA_URL`           | Endpoint Ollama yang dapat dijangkau container, default `http://host.docker.internal:11434`.                        |
| `AI_PLANE_SERVICE_TOKEN`        | Token layanan minimal 32 karakter acak.                                                                             |
| `AI_PLANE_SIGNING_SECRET`       | Kunci penandatanganan base64 dari 32 byte acak.                                                                     |
| `POSTGRES_PASSWORD`             | Kata sandi PostgreSQL LightRAG yang panjang dan acak.                                                               |
| `FIRECRAWL_POSTGRES_PASSWORD`   | Kata sandi PostgreSQL Firecrawl, minimal 32 karakter acak.                                                          |
| `FIRECRAWL_BULL_AUTH_KEY`       | Secret acak 32 karakter yang berbeda dari kata sandi.                                                               |

Samakan `AI_PLANE_SERVICE_TOKEN` dan `AI_PLANE_SIGNING_SECRET` dengan
`LIGHTRAG_SERVICE_TOKEN` dan `LIGHTRAG_SIGNING_SECRET` di Platform.
Sebelum mengganti slot indeks, cadangkan direktori slot aktif dan pastikan
UID/GID dapat menulis ke direktori data tujuan.

## Produksi dan verifikasi

Periksa daftar layanan dari root repositori di host AI.

```sh
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env config --services
```

Harus ada empat layanan AI dan lima layanan Firecrawl. Setelah seluruh
persyaratan terpenuhi, jalankan dan periksa statusnya.

```sh
npm run up:ai-plane
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env ps -a
```

Pastikan kesembilan container sehat. Periksa `/health` pada port 9621 dan
`/` pada port 3002 melalui loopback host AI. Verifikasi dari Platform dengan
[pengujian Knowledge dan Scrape Jobs](../platform/docs/testing.md) di lingkungan uji.
Jangan memuat fixture pada indeks produksi.
