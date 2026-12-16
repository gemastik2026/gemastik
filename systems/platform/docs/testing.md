# Pengujian Platform

[Platform](../README.md) · [Panduan kontribusi](../../../CONTRIBUTING.md)

Gunakan lingkungan uji dengan database, bucket, indeks, dan akun QA terpisah.
Fixture hanya boleh digunakan untuk tes. Jalankan perintah dari root repositori.

## Tes otomatis

```sh
npm run typecheck --workspace @gemastik/platform-api
npm test --workspace @gemastik/platform-api
npm run typecheck --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
```

Untuk tes integrasi API yang memerlukan PostgreSQL, atur `DATABASE_URL_TEST`
ke database khusus tes terlebih dahulu.

```sh
npm run test:integration --workspace @gemastik/platform-api
```

## Verifikasi melalui browser

Setelah [Platform berjalan](../README.md#mulai-cepat), periksa health API dan web.
Gunakan akun sesuai peran dalam skenario. Simpan bukti yang disanitasi di
`test-results/` dan hapus hanya data QA milik sesi tersebut.

| Alur                                                             | Hasil yang diperiksa                                                               |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Knowledge dan Scrape Jobs](../knowledge-exploratory-testing.md) | Unggah atau ambil sumber, tinjau, terbitkan, cari kutipan, lalu tarik publikasi    |
| [Katalog Skill MCP](../skills-exploratory-testing.md)            | Cari Skill, periksa panduan, revisi discovery, koneksi asal, dan batas akses       |
| [Lampiran](attachments.md)                                       | Unggah PDF uji, tunggu konteks siap, tinjau berkas dan batalkan sebelum pengiriman |
| [Koneksi MCP](../README.md#integrasi-mcp)                        | Periksa discovery, pilih layanan, pastikan permintaan konfirmasi sesuai instansi   |

Untuk pengujian yang menulis data melalui MCP gunakan
[tes lintas layanan](../../../CONTRIBUTING.md#pengujian-lintas-layanan).

Katalog warga dan pencarian layanan hanya memuat skill dari revisi terbit.
Publikasi revisi baru mengakhiri sesi dan menutup tawaran yang tertunda untuk
skill yang dihapus atau berubah, sementara sesi skill yang identitas dan
digest-nya tetap sama dilanjutkan pada revisi terbit baru. Uji regresi
mekanisme ini ada di `test/integration/mcp-ownership.test.ts`.
