# Knowledge dan scraping

[Platform](../README.md) · [Pengujian](testing.md) · [AI Plane](../../ai-plane/README.md)

## Dari sumber ke publikasi

Setiap Knowledge Space memiliki satu generasi LightRAG aktif. Dokumen yang
diunggah, teks, dan hasil scraping melalui peninjauan sebelum diterbitkan.
Penyelesaian indeks revisi dan publikasi merupakan dua langkah terpisah.

1. [Worker Knowledge](../api/src/workers/knowledge-worker.service.ts) mengambil pekerjaan
   Publish atau Unpublish secara berurutan per ruang.
2. Worker menyalin daftar dokumen generasi aktif, menerapkan perubahan revisi,
   lalu membangun kandidat di workspace terpisah dari artefak yang ditinjau.
3. Pemeriksaan kandidat mencakup status pemrosesan, checksum, dan referensi
   hasil pencarian. Setelah dokumen terakhir ditarik, periksa hasil tanpa bukti.
4. Transaksi PostgreSQL memeriksa hak worker atas pekerjaan dan generasi dasar
   sebelum mengganti generasi aktif, status revisi, dan status pekerjaan.
5. Generasi lama dapat dibersihkan setelah seluruh pembaca selesai.

[Layanan pencarian](../api/src/knowledge/knowledge-retrieval.service.ts)
mengambil hak baca sementara untuk generasi yang diizinkan, memperbaruinya
selama streaming, dan memeriksa `documentKey` terhadap daftar dokumen.
Percakapan yang sedang menerima jawaban tetap membaca generasi awal.
Pencarian berikutnya memakai generasi baru.

## Scrape Jobs

Admin menjalankan Scrape, Crawl, atau Map dari Platform. Browser memakai API
pada origin Platform. Worker scraping meneruskan pekerjaan ke Firecrawl.
Opsi tersimpan di `web_scrape_jobs.request_options` untuk mendukung Retry
pada pekerjaan gagal atau dibatalkan. Setelah hasil yang disetujui diindeks
atau penemuan Map disimpan, opsi pekerjaan dapat dibersihkan.

## Diagnosis

- **Scrape Jobs tertunda** — periksa worker scraping dan [koneksi Firecrawl](../../ai-plane/README.md#tunnel-ssh).
  Periksa status pekerjaan yang ada sebelum membuat pekerjaan baru.
- **Publikasi tertunda** — periksa worker Knowledge, akses ke penyimpanan,
  `LIGHTRAG_ADAPTER_URL`, `LIGHTRAG_SERVICE_TOKEN` dan `LIGHTRAG_SIGNING_SECRET`.
  Jaga konsistensi `LIGHTRAG_WORKSPACE_SECRET` jika dikonfigurasi.
- **Kutipan tidak sesuai** — cocokkan ruang, revisi yang terbit dan generasi
  aktif. Ulangi pencarian dalam percakapan uji setelah publikasi selesai.

Gunakan [skenario browser Knowledge](../knowledge-exploratory-testing.md)
untuk menguji alur dari unggahan hingga publikasi dan penarikan.
