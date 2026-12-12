# Rencana formulir interaktif dan bantuan AI di Gov-Agent

**Status** · Diimplementasikan (pilot PPID)  
**Pilot** · Permohonan informasi publik PPID  
**Cakupan** · Platform Web, Platform API, dan MCP Server instansi

> Dokumen ini mencatat pilot awal. Untuk pekerjaan berikutnya, gunakan [rencana perbaikan Gov-Agent dan MCP Apps](./rencana-perbaikan-formulir-gov-agent.md). Rencana tersebut menggantikan desain dua formulir, kartu usulan, langkah tinjau terpisah, dan protokol iframe buatan sendiri.

Warga dapat mengisi formulir, mengunggah persyaratan, dan berdiskusi dengan Gov-Agent dalam satu percakapan. AI dapat menyusun draf dari percakapan atau mengusulkan revisi pada kolom yang dipilih. Warga memutuskan perubahan mana yang diterapkan dan kapan pengajuan dikirim.

## Keputusan arsitektur

Gunakan pendekatan **hybrid**. Platform menampilkan formulir standar dari kontrak MCP dan menyediakan host MCP Apps untuk layanan yang memerlukan antarmuka khusus. Kedua tampilan memakai satu draf di Platform API. Instansi tetap menentukan persyaratan, memvalidasi pengajuan, dan mencatat transaksi resmi.

Pilot PPID mencakup tahap 1–4, termasuk bantuan AI. Tahap 5 menambahkan MCP Apps secara terpisah sehingga pilot dapat diuji sebelum host siap. Nama API, tool, dan metadata baru di bawah ini merupakan usulan.

## Alur warga yang menjadi acuan

1. Warga menulis “Saya butuh data anggaran pembangunan jalan tahun 2025 untuk skripsi.” Gov-Agent menawarkan layanan PPID. Setelah warga memilihnya, platform membuka draf dan menawarkan isian awal untuk **Rincian informasi** dan **Tujuan penggunaan**.
2. Warga melengkapi identitas dan mengunggah KTP. Saat unggahan berlangsung, warga tetap dapat bertanya “Apa bedanya melihat informasi dan meminta salinan?” Jawaban muncul tanpa memindahkan fokus dari formulir.
3. Warga memilih **Tujuan penggunaan** lalu mengetik “Buat bagian ini lebih formal.” AI menampilkan teks lama dan usulan baru. Warga dapat menerapkan, menyunting, atau menolak usulan itu.
4. Warga memilih **Tinjau pengajuan**. Platform menunjukkan kolom dan dokumen yang perlu diperbaiki. Setelah valid, warga memeriksa tujuan berbagi dokumen, ringkasan, dan konfirmasi akhir. Bukti dari PPID tampil di percakapan.

## Tahap 1 · Kontrak formulir dan draf parsial

- [x] Gunakan [kontrak layanan](../systems/platform/api/src/conversations/agent/service-contract.ts), [metadata PPID](../systems/ppid/mcp-server/src/ppid/skill.ts), dan [schema tool PPID](../systems/ppid/mcp-server/src/ppid/server.ts) untuk memetakan tipe, pilihan, label, kewajiban, dan batas berkas. Tampilkan hanya kolom layanan yang boleh diedit warga. Kunci idempotensi dan argumen internal tetap milik server.
- [x] Tambahkan metadata opsional `gov.gemastik/form` versi 1 untuk pengelompokan kolom, petunjuk, jenis kontrol, dan izin bantuan AI. Cocokkan setiap path dengan schema. Abaikan petunjuk tampilan yang tidak dikenal. Jika pemetaan data wajib ambigu, pertahankan alur chat yang sudah berjalan.
- [x] Tambahkan penyimpanan draf parsial melalui [migrasi Platform API](../systems/platform/api/src/database/migrations). Ikat draf ke sesi pemilik, percakapan, koneksi, layanan, revisi skill, dan operasi. Simpan nilai per kolom, referensi dokumen per `fieldKey`, revisi draf, waktu simpan, dan kedaluwarsa. Gunakan satu draf aktif per layanan dalam percakapan untuk pilot.
- [x] Pisahkan revisi draf dari `expectedVersion` pada [turn chat](../systems/platform/api/src/conversations/contracts.ts) dan `reviewVersion` pada [operasi pengajuan](../systems/platform/api/src/conversations/agent/ppid-operations.service.ts). Autosave dapat berlangsung tanpa membuat pesan, memanggil model, atau memerlukan `turnId` baru.
- [x] Periksa kepemilikan dan aktivasi layanan pada setiap akses. Tutup akses draf lama saat layanan berakhir atau revisinya tidak kompatibel. Bersihkan data kedaluwarsa sesuai masa simpan sesi dan lampiran. Hindari nilai kolom dan isi dokumen di log.

### Kontrak API yang diusulkan

Semua rute berada di bawah `/api/conversations/{conversationId}/drafts`. Server menentukan operasi yang diizinkan dari layanan aktif.

| Metode dan rute relatif  | Perilaku                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /`                 | Buka atau lanjutkan draf layanan aktif secara idempoten.                                                                                 |
| `GET /{draftId}`         | Kembalikan definisi tampilan, nilai tersimpan, ringkasan dokumen, revisi, dan status.                                                    |
| `PATCH /{draftId}`       | Terima `baseRevision`, identitas perubahan, dan perubahan kolom atau referensi dokumen. Simpan secara atomik dan kembalikan revisi baru. |
| `POST /{draftId}/review` | Periksa revisi, jalankan validasi, lalu siapkan ringkasan terikat versi melalui alur operasi platform.                                   |

Jika revisi tertinggal, kembalikan HTTP 409. Klien mengambil versi terbaru, menerapkan ulang perubahan pada kolom yang tidak terdampak, dan meminta warga memilih bila kolom yang sama berubah. Pengulangan permintaan simpan yang sama harus menghasilkan satu perubahan.

**Selesai ketika** satu kolom dapat disimpan dan dipulihkan setelah muat ulang. Dua tab yang mengedit kolom sama tidak saling menimpa diam-diam.

## Tahap 2 · Formulir dan chat paralel

- [x] Perluas [dialog Gov-Agent](../systems/platform/web/components/gov-agent/dialog.tsx) menjadi dua panel di desktop dan tab **Chat** serta **Formulir** di layar kecil. Pertahankan teks chat yang belum dikirim, posisi gulir, kolom aktif, dan status unggahan saat berpindah tampilan. Sediakan tombol untuk membuka kembali draf dari chat.
- [x] Buat komponen formulir dari kontrak tahap 1. Untuk PPID, kelompokkan identitas pemohon, detail informasi, cara memperoleh informasi, dan dokumen. Sediakan navigasi keyboard, label yang terbaca pembaca layar, serta tautan dari ringkasan kesalahan ke kolom terkait.
- [x] Pisahkan status streaming AI, antrean simpan, dan setiap unggahan. Lakukan autosave setelah jeda mengetik dan saat keluar dari kolom. Tampilkan status menyimpan, tersimpan, atau gagal beserta aksi coba lagi. Pertahankan perubahan lokal saat koneksi terputus.
- [x] Tunggu penyimpanan terakhir sebelum meninjau atau meminta AI menyunting kolom terkait. Pertanyaan umum tetap dapat dikirim saat penyimpanan tertunda. Pembaruan pesan chat tidak boleh mereset formulir.

**Selesai ketika** warga dapat mengetik saat AI menjawab, membaca balasan tanpa kehilangan posisi formulir, serta berpindah tab di ponsel tanpa kehilangan isian.

## Tahap 3 · Dokumen persyaratan dan pengiriman

- [x] Gunakan kembali [layanan lampiran](../systems/platform/api/src/attachments/attachments.service.ts). Tandai tujuan unggahan sejak awal sebagai lampiran chat atau persyaratan formulir. Untuk PPID, sediakan slot `ktp` wajib dan `tor` opsional. Dukung progres, pembatalan, penggantian, penghapusan, dan coba lagi per berkas.
- [x] Pisahkan antrean dokumen formulir dari [pemeriksaan kesiapan lampiran chat](../systems/platform/web/components/gov-agent/attachment-readiness.ts). Verifikasi pemilik, tipe terdeteksi, ukuran, dan kesiapan berkas di server. Abaikan hasil unggahan lama yang selesai sesudah warga mengganti berkas.
- [x] Kecualikan dokumen persyaratan dari parsing untuk AI, input gambar model, pemilihan lampiran otomatis, dan riwayat chat. Tawarkan pembacaan dokumen melalui tindakan terpisah yang menjelaskan tujuan dan meminta izin spesifik. Pengajuan manual tetap tersedia jika ekstraksi gagal atau ditolak.
- [x] Lakukan pemeriksaan lokal selama pengisian. Saat warga memilih **Tinjau pengajuan**, jelaskan data yang akan divalidasi PPID dan panggil `ppid.validate_information_request` dengan isian draf. Petakan kesalahan ke kolom. Gunakan revisi yang sama untuk hasil validasi dan ringkasan.
- [x] Gunakan kembali [kartu persetujuan](../systems/platform/web/components/gov-agent/review-card.tsx) dan alur izin berbagi, review, serta konfirmasi. Ikat ringkasan ke revisi, penerima, operasi, nilai, dan digest berkas. Perubahan membatalkan review dan konfirmasi lama. Perbarui izin jika cakupan berbagi berubah.
- [x] Bekukan revisi selama pengiriman. Hanya platform yang memanggil `ppid.create_information_request` setelah konfirmasi sah. Saat hasil belum pasti, rekonsiliasi dengan kunci idempotensi yang sama sebelum mengizinkan percobaan baru.

**Selesai ketika** kegagalan unggah KTP hanya menghalangi pengajuan yang memerlukannya. Chat tetap aktif, dan penggantian KTP membatalkan persetujuan lama.

## Tahap 4 · Bantuan penulisan dan pengeditan AI

- [x] Tambahkan tindakan **Bantu tulis**, **Perbaiki bahasa**, **Persingkat**, dan **Jelaskan kolom**. Saat fokus berpindah ke chat, pertahankan penanda “Membahas Tujuan penggunaan” yang bisa dilepas warga.
- [x] Di [runtime Gov-Agent](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts), sediakan `get_form_state` untuk konteks yang diizinkan dan `propose_form_changes` untuk usulan satu atau beberapa kolom. Gunakan informasi yang diberikan warga. Tanyakan fakta yang hilang. Batasi data identitas dan dokumen dari konteks umum.
- [x] Kaitkan usulan ke `draftId`, `baseRevision`, path kolom, nilai usulan, dan alasan. Saat formulir aktif, arahkan koreksi melalui jalur usulan yang sama agar `update_draft_field` tidak mengubah salinan lain secara langsung.
- [x] Tampilkan perbandingan per kolom. **Terapkan** menyimpan melalui jalur perubahan tahap 1, **Edit** membuka usulan untuk disunting, **Tolak** mempertahankan nilai lama. **Urungkan** membuat revisi baru. Periksa juga teks lokal yang belum tersimpan sebelum menerapkan usulan.
- [x] Uji ekstraksi identitas dengan dokumen sintetis setelah izin diberikan. Tandai hasil sebagai usulan yang perlu diverifikasi. Abaikan hasil yang merujuk pada berkas yang sudah diganti.

**Selesai ketika** warga dapat meminta draf dari percakapan, memperbaiki satu kolom melalui chat, dan menolak atau mengurungkan perubahan. Balasan AI yang terlambat tidak menghapus ketikan warga.

## Tahap 5 · Host MCP Apps untuk UI khusus

- [x] Perluas [MCP gateway](../systems/platform/api/src/mcp/mcp.gateway.ts) untuk menemukan `_meta.ui.resourceUri` pada tool pembuka tampilan yang diizinkan. Ambil resource `ui://` dari koneksi asal. Gunakan [MCP Apps dan AppBridge](https://modelcontextprotocol.io/extensions/apps/overview) untuk menampilkan aplikasi dalam iframe terisolasi di panel formulir.
- [x] Tetapkan kontrak Gemastik untuk membaca bagian draf yang diizinkan dan mengusulkan perubahan melalui host. Gunakan [`updateModelContext()`](https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html#updatemodelcontext) untuk konteks giliran berikutnya. Persistensi dan pemeriksaan revisi tetap di Platform API.
- [x] Batasi sumber daya, jaringan, izin iframe, serta tool per layanan. Pertahankan pemilih dokumen, kredensial, review, dan konfirmasi di host. Tolak akses lintas layanan dan panggilan transaksi langsung dari aplikasi.
- [x] Uji satu aplikasi contoh dengan draf PPID yang sama. Jika resource gagal dimuat atau aplikasi ditutup, pulihkan formulir standar dari revisi tersimpan. Jika schema tidak dapat ditampilkan, berikan akses kembali ke chat dan jelaskan status draf.

**Selesai ketika** warga dapat berpindah dari MCP App ke formulir standar tanpa kehilangan data tersimpan atau melewati persetujuan platform.

## Pengujian dan peluncuran

| Uji                        | Bukti penerimaan                                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kontrak                    | Label, opsi, kolom wajib, KTP, dan TOR cocok dengan MCP PPID. Uji juga bentuk `payload_documents` sebelum memperluas ke instansi lain.                            |
| Integrasi API              | Simpan parsial, ulangi permintaan, edit dari dua tab, dan coba akses dari sesi lain. Revisi konsisten dan data hanya tersedia bagi pemilik.                       |
| Browser desktop dan ponsel | Jalankan alur warga dengan unggahan lambat, streaming AI, gangguan jaringan, dan muat ulang. Pastikan teks serta fokus tetap sesuai.                              |
| Privasi                    | Periksa pemanggilan model dan worker dengan data sintetis. KTP untuk persyaratan tidak masuk konteks AI tanpa izin.                                               |
| Transaksi                  | Ubah satu isian setelah review, ganti berkas, klik konfirmasi dua kali, dan putuskan respons pengiriman. Hanya revisi sah yang dapat dikirim dan tercatat sekali. |
| Regresi                    | Layanan tanpa metadata formulir tetap bisa diakses lewat chat. Kegagalan MCP App tidak menghilangkan draf.                                                        |

Aktifkan pilot per layanan dengan sakelar terpisah untuk formulir, bantuan AI, dan MCP Apps. Uji tahap 1–4 dengan data sintetis dan simpan bukti di [docs/evidence](./evidence). Jika ada regresi, nonaktifkan fitur terkait sambil mempertahankan akses ke draf tersimpan dan rekonsiliasi transaksi berjalan. Perluas ke Dukcapil dan DPMPTSP setelah pemetaan kontrak dan alur persetujuan masing-masing lulus pengujian.

## Catatan implementasi

- Kontrak `gov.gemastik/form` versi 1 dibaca dari metadata tool MCP. Path yang tidak dikenal diabaikan; bila kolom wajib tidak dapat dipetakan, formulir tidak ditampilkan dan alur chat tetap dipakai.
- Draf parsial disimpan pada `agent_form_drafts`, `agent_form_draft_fields`, dan `agent_form_draft_documents`. Revisi draf terpisah dari `expectedVersion` chat dan `reviewVersion` operasi. `PATCH` memakai `baseRevision`; revisi tertinggal menghasilkan HTTP 409 dan permintaan identik hanya diterapkan sekali.
- Layanan yang berakhir, revisi skill yang berubah, atau aktivasi baru menutup draf lama melalui trigger. Pengiriman membekukan draf sampai hasil transaksi pasti.
- Dokumen persyaratan memakai `upload_purpose = 'form_requirement'` dan tidak masuk parsing AI, konteks gambar, riwayat chat, atau pemilihan lampiran otomatis. Pembacaan dokumen memerlukan izin spesifik dan dicatat pada `agent_form_document_consents`; hasilnya menjadi usulan `verified`.
- Sakelar pilot: `GOV_AGENT_FORM_ENABLED`, `GOV_AGENT_FORM_AI_ENABLED`, dan `GOV_AGENT_MCP_APPS_ENABLED`, ditambah baris opsional `agent_service_form_settings` per `skill_id`.
- Host MCP Apps mengambil resource `ui://` melalui MCP gateway dan menyajikannya dalam iframe `sandbox="allow-scripts"` dengan CSP tanpa jaringan. Aplikasi hanya dapat membaca state yang dikirim host dan mengusulkan perubahan; penerapan, pemilih dokumen, review, dan konfirmasi tetap di host. Jika resource gagal, formulir standar dipulihkan dari revisi tersimpan.
- Bukti pengujian: [docs/evidence/formulir-interaktif-2026-12-12](./evidence/formulir-interaktif-2026-12-12).
