# Rencana integrasi MCP instansi untuk layanan warga

**Status** · Usulan implementasi  
**Cakupan** · Platform Gov-Agent serta MCP PPID, Dukcapil, dan DPMPTSP

Warga dapat memilih layanan, melampirkan dokumen, meninjau pengajuan, dan menerima bukti pengiriman dalam satu percakapan. Setiap instansi menerbitkan skill, memvalidasi persyaratan, dan mencatat transaksi di sistemnya sendiri. Platform mengelola koneksi tepercaya, pemilihan berkas, tampilan review, serta pengiriman keputusan warga. Target integrasi instansi berikutnya adalah cukup mendaftarkan koneksi dan menerbitkan kontrak layanan yang kompatibel.

## Titik awal di repo

| Komponen                                                                                                                             | Kondisi saat ini dan perubahan yang dituju                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Loader skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts)                                                     | Katalog membaca tabel skill dan file paket platform. Alihkan sumber skill layanan ke MCP pemiliknya. Ubah Skill Studio menjadi katalog asal, status, dan revisi setelah migrasi.              |
| [Loader MCP](../systems/platform/api/src/conversations/agent/agent-mcp.ts)                                                           | Pemilihan tool baca-saja menggunakan pola nama. Daftarkan kelas operasi yang disetujui per koneksi supaya runtime dapat menentukan jalur baca, persiapan draf, dan transaksi.                 |
| [Runtime percakapan](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts)                                       | Prompt, tool persiapan, dan kartu pengajuan masih mengenal PPID secara khusus. Pindahkan instruksi layanan ke skill PPID dan gunakan satu komponen review lintas instansi.                    |
| [Operasi PPID](../systems/platform/api/src/conversations/agent/ppid-operations.service.ts)                                           | Sudah ada versi review, checksum, idempotency key, dan rekonsiliasi. Pertahankan perilaku ini saat memindahkan alur ke runtime generik.                                                       |
| [Kontrak PPID v2](../contracts/ppid-mcp-v2.json) dan [lampiran chat](../systems/platform/api/src/attachments/attachments.service.ts) | Kontrak dokumen PPID saat ini menerima data base64. Gunakan kembali penyimpanan dan pemeriksaan lampiran chat, lalu tambahkan pemetaan dari lampiran yang dipilih warga ke argumen file tool. |

## Kontrak implementasi

### 1. Penemuan skill dan kapabilitas

Saat koneksi disinkronkan, catat revisi protokol dan kapabilitas yang dilaporkan server. Untuk revisi `2026-07-28`, gunakan `server/discover` dan sertakan kapabilitas client yang relevan pada request. Jika server mendeklarasikan Resources dan `io.modelcontextprotocol/skills`, ambil katalog melalui `skills/list` dengan pagination. Dukung `skills/get` untuk URI tertentu. Saat skill dipilih, ambil `SKILL.md` dan referensi yang diperlukan melalui `resources/read`. Kaitkan identitas skill dengan koneksi asal dan URI, periksa digest terhadap manifest jika tersedia, serta terapkan kebijakan aktivasi host sebelum memuat instruksi ke konteks model. [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)

Instansi memelihara panduan percakapan di skill dan aturan validasi di tool. Perubahan panduan di satu instansi dapat ditemukan lewat sinkronisasi katalog. Keputusan warga untuk mengirim dokumen atau pengajuan memiliki siklus tersendiri dari persetujuan aktivasi skill.

### 2. Lampiran dari chat ke instansi

Terapkan ekstensi eksperimental `io.modelcontextprotocol/files` dalam adaptor berversi. Gunakan transfer _out-of-band_ untuk pilot. Server menandai argumen dengan `x-mcp-file` dan mencantumkan tipe serta batas ukuran. Host menghubungkan argumen itu ke lampiran milik percakapan melalui pemilih berkas. Sebelum panggilan pertama yang membawa metadata file, tampilkan nama dokumen, kegunaan, dan instansi penerima. Persetujuan berlaku untuk berkas, tujuan, dan operasi yang dipilih. [Draft File Uploads](https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md)

Setelah warga menyetujui, host mengirim metadata. Jika hasilnya `upload_required`, host memeriksa target transfer terhadap kebijakan koneksi, mengirim byte sesuai deskriptor, lalu mengulang panggilan dengan argumen yang sama dan `requestState`. Server memverifikasi berkas sebelum melanjutkan. Simpan referensi lampiran dan digest untuk review. Jaga byte dokumen, kredensial, dan URL transfer di jalur host. Tetapkan masa simpan untuk unggahan sementara ketika warga membatalkan pengajuan. [Alur transfer berkas](https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md)

### 3. Review dan konfirmasi

Gunakan elicitation form mode untuk meminta keputusan eksplisit. Server memvalidasi draf, lalu mengembalikan `resultType: "input_required"` dengan `elicitation/create` di `inputRequests`. Host menyimpan request yang tertunda agar kartu dapat dibuka lagi setelah halaman dimuat ulang. Setelah warga bertindak, host melanjutkan request asli dengan `inputResponses` yang sesuai dan meneruskan `requestState` apabila disediakan server. [MCP Elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)

Sepakati **kontrak ringkasan review Gemastik** sebagai metadata aplikasi berversi yang menyertai permintaan elicitation. Form MCP meminta keputusan warga. Metadata berikut menentukan isi kartu.

| Isi kartu                                      | Sumber                                                       |
| ---------------------------------------------- | ------------------------------------------------------------ |
| Instansi penerima                              | Identitas dari koneksi yang didaftarkan di platform          |
| Layanan, aksi, dan akibat setelah dikonfirmasi | MCP instansi                                                 |
| Isian berlabel dalam urutan tampilan           | Draf yang sudah divalidasi instansi                          |
| Dokumen dan fungsi tiap berkas                 | Referensi draf yang dicocokkan dengan lampiran pilihan warga |
| Identitas operasi, revisi, dan masa berlaku    | State operasi yang diverifikasi server saat dilanjutkan      |

Contoh PPID menampilkan layanan **Permohonan informasi**, rincian **Laporan anggaran 2025**, lampiran **Identitas pemohon · identitas.pdf**, dan tombol **Kirim permohonan**. Dukcapil memakai komponen yang sama dengan label, isian, dan konsekuensi dari layanan kependudukan yang dipilih.

| Tindakan warga                   | Perilaku runtime                                                                                                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kirim permohonan                 | Kirim `accept` dan nilai persetujuan eksplisit yang sesuai schema. Server memverifikasi pengguna, operasi, versi draf, berkas, dan masa berlaku sebelum mencatat transaksi. |
| Ubah isian atau ganti dokumen    | Tutup review aktif. Setelah perubahan, validasi ulang dan terbitkan review dengan revisi baru. Minta izin berbagi untuk dokumen pengganti sebelum transfer.                 |
| Tolak                            | Kirim `decline` dan akhiri permintaan pengiriman.                                                                                                                           |
| Tutup kartu                      | Kirim `cancel`. Draf dapat ditinjau lagi melalui permintaan review baru selama masih berlaku.                                                                               |
| Koneksi putus setelah klik kirim | Rekonsiliasi dengan idempotency key operasi yang sama. Tampilkan status menunggu kepastian hingga instansi mengembalikan hasil.                                             |

Penegakan gate dilakukan di server instansi dan jalur dispatch platform. Model dapat membantu menyiapkan draf. Hanya aksi UI yang terikat ke pengguna dan review aktif yang boleh menghasilkan respons konfirmasi. Operasi final yang menerima panggilan awal wajib meminta review sebelum melakukan mutasi. Tool yang kelas operasinya belum diverifikasi ditahan dari eksekusi langsung.

## Urutan pengerjaan

| Tahap                  | Pekerjaan                                                                                                                                                                                                                            | Kriteria selesai                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Verifikasi protokol | Petakan SDK, gateway, dan transport yang dipakai platform serta ketiga MCP. Buat uji integrasi kecil untuk discovery, hasil perantara upload dan elicitation, serta retry. Tetapkan revisi draft file uploads yang diuji.            | Client dan satu server uji dapat menyelesaikan putaran penuh. Koneksi lama tetap dapat menjalankan alur yang telah didukung.                                       |
| 2. Publikasi skill     | Terbitkan skill permohonan informasi dari MCP PPID. Tambahkan katalog remote dan aktivasi sesuai instansi di platform.                                                                                                               | Perubahan skill PPID terbaca setelah sinkronisasi tanpa edit instruksi di platform. Dua instansi dapat memakai nama skill yang sama dengan identitas terpisah.     |
| 3. Runtime generik     | Implementasikan pemilih lampiran, adaptor upload, penyimpanan request tertunda, renderer review, dan penanganan aksi UI. Definisikan schema metadata Gemastik dan aturan kelas operasi.                                              | Satu skenario integrasi dapat berhenti untuk izin berkas, berhenti lagi untuk review, lalu dilanjutkan setelah reload.                                             |
| 4. Pilot PPID          | Migrasikan permohonan informasi dari kontrak dan gate lama. Hubungkan validasi, berkas sementara, konfirmasi, dan rekonsiliasi ke API PPID.                                                                                          | Satu pengajuan dengan lampiran menghasilkan satu nomor registrasi. Membatalkan setelah upload menghasilkan nol pengajuan resmi.                                    |
| 5. Uji lintas instansi | Migrasikan satu layanan Dukcapil memakai runtime dan komponen web yang sama, lalu satu layanan DPMPTSP. Inventarisasi dan migrasikan setiap tool transaksi lain, termasuk keberatan PPID.                                            | Tiap instansi lulus skenario penerimaan yang sama. Menambah layanan cukup dengan mengubah skill, schema, dan handler di sisi instansi.                             |
| 6. Peralihan penuh     | Aktifkan per koneksi dan layanan. Pertahankan jalur asal untuk operasi yang sedang berjalan. Pindahkan seluruh penulisan skill layanan ke repo instansi, lalu nonaktifkan editor dan dispatcher khusus setelah operasi lama selesai. | Semua layanan aktif memakai skill milik instansi dan transaksi yang memerlukan konfirmasi terikat pada keputusan warga. Riwayat pengajuan lama tetap dapat dibaca. |

**Pemulihan saat migrasi.** Simpan versi kontrak serta jalur eksekusi pada setiap operasi. Bila pilot bermasalah, arahkan percakapan baru pada layanan terdampak ke alur lama yang sudah memiliki gate. Untuk layanan tanpa alur lama yang setara, tangguhkan pengajuan dan pertahankan fitur baca. Rekonsiliasi operasi berstatus kirim atau belum pasti melalui jalur asal sebelum menawarkan pengajuan baru.

## Skenario penerimaan

- [ ] Warga menanyakan persyaratan. Agen memuat skill instansi yang tepat dan menjawab tanpa memulai upload atau pengajuan.
- [ ] Warga melampirkan dua file dan memilih satu untuk PPID. Hanya file terpilih yang dikirim setelah warga menyetujui tujuan. Instansi lain tetap membutuhkan keputusan berbagi tersendiri.
- [ ] Warga menolak berbagi. Instansi tidak menerima metadata atau byte file. Berkas yang salah tipe, terlalu besar, atau gagal diverifikasi menghasilkan pesan yang menunjuk dokumen yang perlu diganti.
- [ ] Kartu menampilkan instansi, aksi, seluruh isian yang akan diajukan, dokumen, dan akibat pengiriman. Mengedit draf atau mengganti berkas membuat kartu sebelumnya kedaluwarsa.
- [ ] Penolakan, penutupan kartu, dan pesan chat “ya” masing-masing menghasilkan nol transaksi. Membuka kembali percakapan menampilkan status draf yang sesuai.
- [ ] Klik ganda, dua tab, atau respons yang terputus menghasilkan maksimal satu transaksi. Bukti pengiriman yang ditampilkan berasal dari instansi.
- [ ] Koneksi tanpa dukungan protokol baru menggunakan jalur kompatibel yang ditetapkan per layanan. Runtime mencegah pengiriman ketika tidak tersedia gate yang sesuai.
- [ ] PPID, Dukcapil, dan DPMPTSP lulus skenario tersebut melalui komponen chat yang sama. Audit dapat menelusuri instansi, versi draf, keputusan, waktu, dan hasil melalui ID operasi tanpa menyimpan isi dokumen di log.
