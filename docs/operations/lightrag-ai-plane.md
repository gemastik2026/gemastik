# Operasi AI Plane

AI Plane menjalankan `lightrag-adapter`, `lightrag-postgres`, `mineru-api`,
`ai-inference`, dan layanan Firecrawl. Model aktif adalah `gemma4:26b` untuk
ekstraksi dan jawaban, `bge-m3` untuk embedding, dan
`BAAI/bge-reranker-v2-m3` untuk reranking.

Lihat [panduan AI Plane](../../systems/ai-plane/README.md) untuk instalasi awal
dan konfigurasi model. Instalasi model pada host merupakan tindakan operator
terpisah dari pengemasan dan rilis aplikasi.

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
