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

## Catatan desain

- Nama workspace internal adalah prefiks `w_` ditambah 32 karakter heksadesimal
  digest SHA-256. Kunci publik 64 karakter bila diberi sufiks
  `_chunk_entity_relation` melebihi batas identifier PostgreSQL 63 byte, sehingga
  digest menjaga isolasi tenant dan nama tetap valid untuk Apache AGE.
- Batas `query_timeout_seconds` default 90 detik dengan rentang 1 sampai 120
  detik, karena tahap jawaban ter-grounding dapat melewati jendela 20 detik
  tanpa boleh menggantung tanpa batas.
- Callback peran LightRAG dapat meneruskan `llm_model_kwargs`; adapter memiliki
  endpoint Ollama internal dan membuang kata kunci `host` duplikat sebelum
  memanggil klien.
- Embedding dokumen hasil pindaian diproses dengan `embedding_batch_num=32` dan
  `embedding_func_max_async=4` agar tahap penggabungan graf tidak menjadi antrean
  serial. Peran `vlm` tetap aktif untuk gambar yang ditandai MinerU.
- Berkas sumber sementara harus berada langsung di direktori input workspace
  karena LightRAG hanya menemukan berkas tertunda di sana. Setelah pipeline
  selesai, sisa berkas staging dihapus tanpa menyentuh direktori arsip parser.
- Status dokumen tetap dipolling sampai status terminal karena koordinator
  pipeline LightRAG dapat kembali sebelum worker parser selesai.
- Retry ingestion dengan kunci dokumen yang sama menghidupkan kembali baris
  metadata yang sudah dihapus dengan generasi idempotensi baru.
- Query `mix` yang tidak mengembalikan cukup chunk untuk judul dokumen mencoba
  pass `naive` deterministik. Hanya chunk mentah yang kunci dokumennya cocok
  dengan manifes pemanggil yang dikembalikan; ringkasan graf dan baris metadata
  dibuang. Sitasi di luar bukti akhir ditolak agar konten yang tidak tervalidasi
  tidak bocor ke jawaban warga.
- Kunci konteks operasi diturunkan dari secret penandatanganan dan nama operasi
  sehingga tanda tangan satu operasi tidak dapat diputar ulang untuk operasi
  lain.
- `firecrawl/init-nuq.sql` menjaga penambahan kolom `ttl` tetap idempoten karena
  volume Docker lama hanya menjalankan skrip init saat pertama dibuat.
- Image Docker mengunci versi paket apt dan header PostgreSQL memakai arsip
  minor yang sama dengan runtime untuk mencegah perbedaan simbol. Image MinerU
  menyaring record pip-compile milik stack GPU vLLM, lalu menyalin paket dengan
  hardlink dan menghapus `transformers`, `huggingface_hub`, serta `tokenizers`
  dari salinan runtime agar memakai versi vLLM. `USER` dan `LOGNAME` disetel
  karena container berjalan dengan UID host tanpa entri `/etc/passwd`.
- Skrip rilis mengandalkan symlink `current` di `$root/current`, bukan di dalam
  direktori `releases`. Alur deploy memvalidasi Compose, mencatat kapasitas
  disk, menjalankan preflight, menarik dan membangun image, menyalakan kandidat,
  memverifikasi serta memulihkan rilis lama bila gagal, mencatat image aktif,
  memindahkan symlink secara atomik, lalu membersihkan artefak lama.
- LightRAG membaca `sys.argv` saat impor sehingga test harus mengatur argumen
  sebelum modul aplikasi dimuat. Test unit memalsukan modul LightRAG agar dapat
  berjalan tanpa dependensi tersebut, dan test acceptance menjaga fingerprint
  pipeline melalui `_expected_pipeline_hash`.

## Pengemasan dan verifikasi

Jalankan dari root checkout bersih pada commit yang telah diperiksa CI.
Paket memuat manifest SHA-256 dan identitas commit. Direktori tes serta
fixture tidak ikut dalam paket rilis.

```sh run
scripts/ai-plane-release package --output /tmp/ai-plane-release.tar
tar -tf /tmp/ai-plane-release.tar
```

Periksa status layanan yang sedang berjalan dan pastikan indeks kandidat
memakai slot tersendiri sebelum melakukan deploy.

```sh run
scripts/ai-plane-release status
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
scripts/ai-plane-release verify
```

Deploy memvalidasi manifest, konfigurasi Compose dan kapasitas disk,
membangun image kandidat, serta memverifikasi layanan sebelum mengalihkan
symlink rilis aktif. Jika verifikasi gagal, skrip mengembalikan layanan ke
rilis sebelumnya dan mempertahankan artefak kandidat untuk diagnosis.

Jaga model Ollama dan data produksi selama rilis. Jangan gunakan perintah
pembersihan Docker yang global atau melakukan perubahan model sebagai bagian
dari deploy. Jalankan pengujian dengan database dan indeks terisolasi.

## Pemulihan

Untuk kandidat yang gagal, periksa log layanan melalui SSH operator dan
gunakan `retry` dengan SHA kandidat lengkap setelah penyebabnya diperbaiki.
Gunakan `rollback` dengan SHA rilis terdahulu jika pemulihan memerlukan
pengemasan ulang. `abandon` hanya berlaku untuk kandidat yang gagal serta
bukan rilis aktif.
