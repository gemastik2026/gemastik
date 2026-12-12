# Rencana perbaikan Gov-Agent dan MCP Apps

**Status** · Implementasi pilot PPID selesai; uji browser akhir masih terbuka
**Pilot** · Permohonan Informasi PPID
**Acuan** · [Implementasi awal](./rencana-formulir-interaktif-gov-agent.md) dan [bukti 12 Desember 2026](./evidence/formulir-interaktif-2026-12-12/README.md)

Penerimaan API/model saat ini lulus **11/11**. Implementasi, cakupan, dan uji yang sudah berjalan ada di [bukti penerimaan](./evidence/perbaikan-formulir-2026-12-12/README.md); rincian sesi Chromium sebelumnya dan uji yang perlu diulang ada di [bukti browser](./evidence/perbaikan-formulir-browser.md).

## Pengalaman yang dituju

Warga memilih layanan dan langsung mendapat penjelasan dari Gov-Agent di chat. Jika layanan menyediakan MCP App yang dapat digunakan, formulir instansi terbuka di kanan dalam jendela Gov-Agent yang sama. Chat di kiri tetap aktif. Tanpa MCP App, warga melanjutkan percakapan seperti biasa.

| Kondisi layanan                                               | Tampilan dan perilaku                                                                                                                                                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tidak ada aplikasi, fitur dimatikan, atau kontrak tidak cocok | Hanya chat. Jangan membuat draf formulir baru, menampilkan tab kosong, atau memberi tahu warga tentang fitur yang tidak tersedia.                                                                           |
| Aplikasi siap di desktop                                      | Chat dan formulir terlihat bersamaan. Masing-masing dapat digulir sendiri.                                                                                                                                  |
| Aplikasi siap di layar sempit                                 | Tab **Chat** dan **Formulir** di dalam dialog, tanpa angka. Mulai di Chat agar penjelasan terbaca. Pertahankan kedua tampilan saat berpindah tab.                                                           |
| Aplikasi gagal dimuat atau berhenti merespons                 | Pertahankan chat, simpan draf yang sudah ada, dan pulihkan aplikasi dari revisi terakhir saat tersedia lagi. Jika pengisian terganggu, beri tahu sekali di chat dan tawarkan mencoba lagi lewat percakapan. |

Panel kanan hanya memuat kolom, unggahan yang disyaratkan layanan, pesan validasi di tempatnya, dan tombol **Kirim**. Tidak ada formulir standar, pemilih tampilan, panel bantuan AI, kartu usulan, perbandingan nilai, ringkasan kesalahan, atau tahap tinjau terpisah. Jangan menambah bilah, tombol pembuka formulir, penanda fokus, atau notifikasi di sekitar kotak pesan maupun di luar dialog.

### Contoh satu percakapan

1. Warga memilih **Permohonan Informasi**. Gov-Agent menjawab, “Melalui layanan ini Anda bisa meminta informasi publik dari PPID. Siapkan KTP dan jelaskan informasi yang Anda perlukan serta tujuan penggunaannya. Saya bisa membantu menulis kedua bagian itu. Informasi apa yang Anda butuhkan?”
2. Warga menulis, “Bantu aku isi formnya. Aku perlu data anggaran jalan tahun 2025 untuk skripsi.” Kolom **Rincian informasi** dan **Tujuan penggunaan** langsung terisi. Setelah penyimpanan berhasil, AI menyebutkan kedua kolom yang diisi. Identitas yang belum diberikan tetap kosong.
3. Sambil mengunggah KTP, warga bertanya, “Apa bedanya melihat informasi dan meminta salinan?” AI menjawab di kiri tanpa mengubah pilihan. Permintaan berikutnya, “Buat tujuannya lebih formal”, hanya memperbarui **Tujuan penggunaan**.
4. Warga menekan **Kirim**. Jika nama kosong, fokus berpindah ke **Nama lengkap** dan “Nama lengkap wajib diisi” muncul sekali di bawahnya. Setelah dilengkapi, satu klik **Kirim** mengirim permohonan. Bukti PPID muncul di chat.

## Temuan yang menentukan prioritas

| Gambar     | Temuan dan dampak                                                                                                                                                                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5          | Saat layanan diterima, [runtime](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts) menyusun pesan “Layanan … aktif”. Pada pesan berikutnya, pembuatan tool dapat gagal sebelum model menjawab. Reproduksi lokal dijelaskan di tahap 1.                                        |
| 2 dan 3    | [Aplikasi PPID](../systems/ppid/mcp-server/src/ppid/form-app.ts) mengirim setiap `change` sebagai `gemastik/form/propose`. [Panel](../systems/platform/web/components/gov-agent/form-panel.tsx) menampilkan usulan, daftar kesalahan, dan pemilih tampilan. Bahkan isian manual masuk antrean usulan. |
| 1, 4 dan 6 | [Dialog](../systems/platform/web/components/gov-agent/dialog.tsx) menambah kontrol di atas kotak pesan dan angka pada tab. Judul, layanan aktif, dan aksi berebut ruang di header sempit. Periksa ukuran aktual dan batas dialog saat menguji.                                                        |
| 7          | [Host](../systems/platform/web/components/gov-agent/mcp-app-frame.tsx) menangani pesan iframe sendiri. [Server PPID](../systems/ppid/mcp-server/src/ppid/server.ts) menempelkan URI pada tool pengiriman dan menyajikan resource sebagai `text/html`.                                                 |

Catatan browser lama berasal dari implementasi formulir standar. Implementasi baru memakai SDK resmi `@modelcontextprotocol/ext-apps` di host dan aplikasi PPID, menghapus alur usulan, dan mengganti review terpisah dengan validasi serta pengiriman dari tombol **Kirim**. Skrip penerimaan kini memeriksa 11 skenario API/model. Uji browser penuh perlu diulang untuk versi ini, termasuk unggah TOR setelah validasi bersyarat.

## Status implementasi

- [x] Hanya layanan dengan MCP App aktif yang menampilkan panel formulir di dalam dialog. Layanan lain tetap memakai chat.
- [x] Chat dan formulir berbagi satu draf; perubahan dari aplikasi dan bantuan AI disimpan langsung.
- [x] Panel hanya menampilkan aplikasi layanan, dokumen persyaratan, validasi di kolom, dan tombol **Kirim**. Kartu usulan dan endpoint usulan telah dihapus; usulan pending lama ditutup lewat migrasi.
- [x] Pemilihan layanan mendapat penjelasan AI. Area composer tidak lagi memiliki baris kontrol formulir tambahan.
- [x] SDK `App`, `AppBridge`, `PostMessageTransport`, `registerAppTool`, `registerAppResource`, serta MIME resmi MCP Apps digunakan.
- [x] Typecheck API/Web/MCP, lint API/Web/MCP, tes komponen/reducer, tes MCP, dan acceptance API 11/11 lulus.
- [ ] Ulangi uji browser pada versi UI terbaru untuk ukuran layar, chat paralel, unggah TOR, dan kirim dengan validasi.

## 1. Pulihkan chat dan jelaskan layanan saat dipilih

- [ ] Tambahkan uji regresi yang membangun agen sesungguhnya dengan draf aktif. Pada uji lokal terisolasi dengan `@openai/agents@0.14.0` dan `zod@4.4.3`, pembuatan `propose_form_changes` melempar `UserError` untuk `reason.optional()` di tingkat utama, lalu di `changes[].reason`. Kedua field yang dibuat wajib tetapi boleh bernilai `null` lolos konversi. Ini membuktikan kegagalan konstruksi tool. Cocokkan dengan jejak sesi untuk memastikan penyebab gambar 5.
- [ ] Keluarkan tool usulan dari daftar aktif. Uji konversi skema semua tool penggantinya dengan SDK terpasang. Jika bantuan pengisian gagal, pertahankan tanya jawab biasa dan isian manual. Catat tahap gagal, kode, dan ID korelasi tanpa isi percakapan atau nilai kolom.
- [ ] Pada aktivasi yang berhasil, gunakan panduan skill aktif dan konteks percakapan untuk menghasilkan satu balasan AI tentang tujuan, syarat utama, dan langkah pertama. Berlaku juga untuk layanan tanpa aplikasi. Hindari menanyakan ulang fakta yang sudah tersedia. Jika model gagal, gunakan ringkasan dari metadata layanan. Jangan ulangi saat muat ulang atau koneksi pulih.
- [ ] Uji “bantu aku isi form nya” lalu “halo?” dengan dan tanpa draf, termasuk saat aplikasi masih dimuat. Setiap pesan mendapat jawaban. Jika fakta belum cukup, AI menanyakan informasi yang kurang.

## 2. Gunakan SDK resmi dan satu tampilan instansi

- [ ] Gunakan [`@modelcontextprotocol/ext-apps@1.7.5`](https://github.com/modelcontextprotocol/ext-apps/blob/v1.7.5/package.json) sebagai titik awal karena mendukung `@modelcontextprotocol/sdk@1.29.0` yang dipakai repositori. Kunci dependensi di workspace terkait dan lockfile. Verifikasi build Node dan browser, termasuk ukuran bundel terhadap batas 300 KiB pada API.
- [ ] Di PPID, gunakan [`registerAppTool` dan `registerAppResource`](https://github.com/modelcontextprotocol/ext-apps/blob/v1.7.5/src/server/index.ts) dari `/server`. Sediakan tool pembuka tanpa efek transaksi dengan `_meta.ui.resourceUri`, resource `ui://`, dan `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`). Hubungkan pembuka ke skill dan operasi PPID secara eksplisit. Membuka formulir tidak boleh memanggil `ppid.create_information_request`.
- [ ] Sesuaikan [gateway](../systems/platform/api/src/mcp/mcp.gateway.ts), [pemetaan tool](../systems/platform/api/src/conversations/agent/agent-mcp.ts), [kontrak](../systems/platform/api/src/conversations/agent/form-contract.ts), dan [layanan draf](../systems/platform/api/src/conversations/agent/form-drafts.service.ts). Temukan aplikasi per layanan aktif, periksa izin, URI, asal koneksi, MIME, dan kecocokan operasi sebelum membuka draf. Pertahankan schema sebagai aturan data dan validasi. Metadata `gov.gemastik/form` saja tidak membuka panel.
- [ ] Gunakan [`AppBridge` dan `PostMessageTransport`](https://apps.extensions.modelcontextprotocol.io/api/classes/app-bridge.AppBridge.html) dari `/app-bridge` di Web dan [`App`](https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html) di bundel PPID. Sambungkan, tunggu inisialisasi, kirim data awal dan pembaruan melalui SDK, lalu tutup koneksi saat layanan berakhir. Hapus listener protokol manual dan pesan `gemastik/*`.
- [ ] Batasi panggilan aplikasi ke pembacaan dan perubahan draf milik sesi aktif. Pertahankan sandbox, CSP, kredensial, pemilih berkas, dan tombol Kirim di bawah kendali host. Jangan teruskan semua tool MCP ke iframe. Gunakan `updateModelContext()` hanya untuk konteks kolom yang diizinkan pada pesan berikutnya.
- [ ] Di [provider](../systems/platform/web/components/gov-agent/provider.tsx), ikat aplikasi ke percakapan, layanan, dan versi aktivasi. Hindari panel berkedip saat pencarian aplikasi. Bersihkan fokus, koneksi, dan respons terlambat ketika layanan berganti. Jika aplikasi gagal, nonaktifkan juga akses AI ke draf tersembunyi. Jangan menghapus draf tersimpan.

## 3. Satukan pengeditan manual dan bantuan lewat chat

- [ ] Gunakan satu draf Platform API. Aplikasi PPID mengirim perubahan kolom ke host. [Pengelola draf](../systems/platform/web/components/gov-agent/use-form-draft.ts) menyimpan lewat `PATCH` dengan `baseRevision` dan kunci perubahan unik. Gabungkan ketikan beruntun, simpan saat keluar kolom, dan abaikan nilai identik. Perbarui hanya kontrol yang berubah agar kursor dan posisi gulir tetap.
- [ ] Pertahankan `get_form_state` untuk data yang diizinkan. Saat warga meminta pengisian atau revisi, arahkan AI ke satu jalur edit draf. Gunakan hanya fakta yang diberikan dan kolom yang diizinkan. Pertanyaan informasional tidak memicu edit. Sesuaikan [panduan PPID](../systems/ppid/mcp-server/src/ppid/skill.ts) dan prompt runtime agar alur aplikasi tidak membuat draf transaksi kedua atau kartu review.
- [ ] Alirkan perubahan AI terstruktur ke host dengan ID draf, revisi awal, ID perubahan, dan kolom tujuan. Lewatkan perubahan melalui antrean simpan yang sama. Tampilkan kalimat hasil di chat setelah host menerima respons `PATCH`, sehingga model tidak perlu menunggu balasan lewat stream satu arah. Jika kolom telah diedit warga sejak permintaan, pertahankan ketikannya dan jelaskan singkat di chat. Pada 409, muat revisi terbaru dan gabungkan hanya kolom yang tidak bertabrakan.
- [ ] Pisahkan status chat, penyimpanan, dan unggahan. Jika penyimpanan gagal, pertahankan ketikan lokal dan coba lagi tanpa memblokir chat. Saat bantuan AI dimatikan, pertahankan aplikasi untuk pengisian manual dan izinkan tanya jawab biasa tanpa akses model ke draf.
- [ ] Hapus alur usulan dari UI, reducer, kontrak stream, endpoint, dan prompt. Jangan menerapkan usulan lama secara otomatis. Tutup usulan tertunda setelah klien lama dinonaktifkan tanpa mengubah nilai draf. Pertahankan pemisahan lampiran chat dan berkas persyaratan. AI hanya boleh membaca dokumen dengan izin khusus.

## 4. Rapikan dialog, validasi, dan pengiriman

- [ ] Ubah [dialog](../systems/platform/web/components/gov-agent/dialog.tsx) dan [CSS](../systems/platform/web/app/globals.css). Pertahankan “Gov-Agent” satu baris. Ringkas nama layanan dan pindahkan aksi sekunder ke menu di layar sempit. Pastikan kotak pesan, lampiran, penghitung, dan tombol kirim chat memiliki jarak dari tepi serta tetap terlihat saat keyboard terbuka. Hindari gulir bertingkat di panel formulir.
- [ ] Satukan tampilan kolom PPID, unggahan KTP wajib, TOR opsional, dan tombol **Kirim** dalam satu alur visual. Petakan kesalahan lokal dan instansi berdasarkan `fieldKey`, hilangkan duplikasi, kaitkan dengan `aria-describedby` dan `aria-invalid`, lalu fokuskan kesalahan pertama saat pengiriman gagal. Hapus pesan yang sudah tidak berlaku. Letakkan kegagalan umum singkat di dekat Kirim. Jangan menyalin validasi ke chat.
- [ ] Gunakan formulir yang terlihat sebagai tempat warga memeriksa isian. Sertakan keterangan singkat di tombol atau tepat di dekatnya, misalnya “Dengan menekan Kirim, Anda mengirim data dan berkas ini ke PPID untuk didaftarkan.” Satu klik warga menjadi persetujuan eksplisit untuk data, penerima, dan dokumen yang terlihat saat itu.
- [ ] Tambahkan `POST /api/gov-agent/conversations/{conversationId}/drafts/{draftId}/submit` di Web, [controller API](../systems/platform/api/src/conversations/form-drafts.controller.ts), dan [layanan operasi](../systems/platform/api/src/conversations/agent/ppid-operations.service.ts). Tunggu simpan terakhir dan unggahan, validasi, cocokkan revisi serta digest berkas, catat persetujuan, lalu bekukan dan kirim lewat platform. Perbarui aturan persetujuan server untuk jalur ini tanpa menyimulasikan klik pada kartu lama. Jika data berubah, batalkan pengiriman dan minta klik baru. Chat biasa tetap memakai alur layanan yang berlaku.
- [ ] Cegah transaksi dari AI, iframe, dan jawaban “ya”. Klik ganda, dua tab, atau respons putus harus menghasilkan maksimal satu transaksi. Periksa hasil dengan kunci yang sama sebelum mencoba ulang. Tampilkan nomor registrasi hanya dari hasil resmi PPID.

## 5. Bukti penerimaan dan peluncuran

Jalankan pengujian API, Web, dan MCP PPID serta Playwright dengan data sintetis pada lingkungan uji. Perbarui skrip penerimaan dan [uji komponen](../systems/platform/web/tests/components/gov-agent-form.test.tsx). Simpan bukti baru terpisah dari bukti pilot lama.

| Skenario                                                         | Syarat lulus                                                                                                                                                                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop 1440 dan 1024 px, layar 620 dan 390 px, batas 900/901 px | Tidak ada luapan, header terbelah, kontrol terpotong, angka usulan, atau elemen tambahan di luar dialog. Tab hanya pada layar sempit dengan aplikasi aktif.                                                             |
| PPID dengan SDK asli                                             | Browser menyelesaikan inisialisasi, mengedit kolom di iframe, memulihkan nilai setelah reload, dan menerima pembaruan AI tanpa kehilangan fokus. Simpan tangkapan layar dan jejak panggilan tanpa data pribadi.         |
| Chat paralel                                                     | Ulangi contoh percakapan, termasuk AI lambat, mengetik bersamaan, unggahan aktif, dan pindah tab. Tidak ada perubahan manual tertimpa, usulan ganda, atau pesan hilang.                                                 |
| Tanpa aplikasi dan gangguan                                      | Uji layanan lain dari instansi yang sama, sakelar mati, URI salah, timeout, dan pindah layanan. Chat tetap berfungsi, tidak ada formulir standar, draf lintas layanan, atau operasi pembukaan yang mengirim pengajuan.  |
| Validasi dan transaksi                                           | Data salah menghasilkan pesan di kolom dan nol transaksi. Data sah menghasilkan satu pengajuan lewat satu klik. Uji perubahan berkas, klik ganda, dua tab, respons putus, dan penolakan panggilan langsung dari iframe. |

Mulai dari PPID. Aktifkan panel setelah seluruh skenario lulus. Jika terjadi regresi, matikan MCP Apps untuk layanan tersebut dan lanjutkan lewat chat. Pertahankan draf tersimpan serta rekonsiliasi transaksi yang sedang berjalan.
