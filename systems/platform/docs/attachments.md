# Lampiran percakapan

[Platform](../README.md) · [API](../api/README.md) · [Pengujian](testing.md)

## Kesiapan berkas

[Layanan lampiran](../api/src/attachments/attachments.service.ts) memisahkan
kesiapan berkas asli (`transportState`) dari kesiapan isi untuk model
(`contextState`). Dokumen yang gagal diproses masih dapat memiliki berkas asli
yang siap dikirim sesuai kebijakan layanan.

| Status konteks | Arti                                                               |
| -------------- | ------------------------------------------------------------------ |
| `ready`        | Teks langsung, gambar yang didukung, atau hasil ekstraksi tersedia |
| `pending`      | Pemrosesan dokumen belum selesai                                   |
| `failed`       | Ekstraksi gagal, periksa kode kegagalan yang aman                  |
| `unavailable`  | Format tidak menyediakan konteks untuk model                       |

## Pemrosesan

Gunakan `GOV_AGENT_ATTACHMENT_KEY` yang sama pada API dan worker, berupa
kunci 32 byte dalam Base64. Lindungi kunci karena diperlukan untuk membaca
kembali berkas terenkripsi.

1. API menyimpan berkas asli terenkripsi di bucket privat lampiran.
2. [Worker lampiran](../api/src/workers/attachment-worker.service.ts)
   mengambil pekerjaan `parse_document` dan mendekripsi berkas dengan
   penanda `original`.
3. Untuk PDF dengan koneksi AI Plane, worker menggunakan
   [profil chat-fast](../api/src/workers/ai-plane-parse.ts).
   Halaman hasil pindai dapat dirender sebagai gambar. Jika ekstraksi tidak
   memadai dan tidak ada halaman yang dapat dirender, periksa
   `QUALITY_FLOOR_NOT_MET`.
4. Worker mengenkripsi hasil dengan penanda `artifact`, menyimpan
   `artifacts/{attachmentId}/parsed.json` beserta gambar halaman bila ada,
   lalu memperbarui `agent_attachment_artifacts`.

## Peninjauan dan pemulihan

Sebelum konfirmasi, periksa nama berkas, MIME, ukuran, dan kecocokan dengan
kolom tujuan. Gunakan versi tinjauan (`reviewVersion`) yang berlaku.
Jika pilihan berkas berubah, tinjau dan konfirmasikan kembali. Sesuaikan
format pengiriman dengan skema tool yang ditemukan melalui `tools/list`.

Jika pemrosesan gagal, periksa worker dan [AI Plane](../../ai-plane/README.md).
Gunakan `retryProcessing` untuk mencoba ekstraksi ulang jika diizinkan.
Pisahkan tindakan ini dari pengiriman pengajuan ke instansi.

Untuk diagnosis, catat ID pekerjaan dan kode kegagalan. Jangan menyalin isi
berkas, Base64, URL data, nama warga, referensi objek, atau IV ke log.
