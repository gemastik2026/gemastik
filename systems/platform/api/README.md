# API Platform

[Platform](../README.md) · [Pengujian](../docs/testing.md)

API NestJS melayani `/api/*`. Next.js meneruskan permintaan dari origin
aplikasi melalui `API_INTERNAL_URL`. Untuk menjalankan stack lengkap, ikuti
[mulai cepat Platform](../README.md#mulai-cepat).

## Menjalankan API di host

Siapkan [dependensi](../../../CONTRIBUTING.md) dan `systems/platform/.env`.
Dari root repositori, jalankan PostgreSQL serta kedua proses SeaweedFS dengan
port pengembangan. Pastikan port belum dipakai stack lain.

```sh
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env up -d --wait platform-db platform-seaweedfs platform-seaweedfs-s3
```

Atur variabel pada proses host sesuai [konfigurasi API](src/config/configuration.ts).
Compose membaca berkas env untuk container. Ekspor nilai yang dibutuhkan
secara terpisah untuk proses npm di terminal.

- Arahkan `DATABASE_URL` ke PostgreSQL lokal (port 5432) menggunakan user,
  password, dan nama database dari konfigurasi Platform.
- Atur `STORAGE_ENDPOINT` dan `STORAGE_PUBLIC_ENDPOINT` ke `http://localhost:8333`,
  lalu samakan `STORAGE_ACCESS_KEY` dan `STORAGE_SECRET_KEY` dengan gateway.
- Gunakan [alamat AI untuk host](../../ai-plane/README.md#tunnel-ssh) dan
  [kunci Platform](../README.md#konfigurasi) yang sesuai lingkungan pengembangan.

```sh
npm run migration:run --workspace @gemastik/platform-api
npm run bootstrap --workspace @gemastik/platform-api
npm run dev --workspace @gemastik/platform-api
```

Periksa [health API](http://localhost:4000/api/health). Migrasi berada di
[direktori migrasi TypeORM](src/database/migrations/). Jalankan bootstrap
setelah migrasi, termasuk saat membuat database baru.

## Worker

Jalankan build sekali lalu gunakan satu terminal per worker jika menguji
pemrosesan asinkron di host. Pakai konfigurasi database, penyimpanan dan
enkripsi yang sama dengan API.

```sh
npm run build --workspace @gemastik/platform-api
npm run start:knowledge-worker --workspace @gemastik/platform-api
npm run start:attachment-worker --workspace @gemastik/platform-api
npm run start:scraping-worker --workspace @gemastik/platform-api
```

## Penyimpanan objek

Bucket untuk staging, lampiran, Knowledge, hasil scraping, paket Skill, dan
logo instansi bersifat privat. API memeriksa kepemilikan sebelum menerbitkan
URL sementara melalui `STORAGE_PUBLIC_ENDPOINT`. Worker memakai `STORAGE_ENDPOINT`.
Hindari menampilkan object key mentah di browser.

SeaweedFS menjalankan filer dan gateway S3 secara terpisah. Gateway memakai
[templat kredensial](../seaweedfs/s3.json.template). Periksa keduanya jika
database sehat tetapi unggahan gagal.
