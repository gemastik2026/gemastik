# Rencana registry skill pelayanan AI Plane

**Status** · Terimplementasi

Warga dapat mencari, memilih, dan berganti pelayanan dalam satu percakapan. Setiap percakapan memiliki paling banyak satu skill pelayanan aktif. AI Plane mempertahankan riwayat percakapan saat layanan berganti. Instruksi dan nama tool dari giliran sebelumnya bisa tetap diingat model. Akses aktual pada setiap panggilan mengikuti pilihan terbaru yang disetujui warga.

## Alur percakapan

| Peristiwa                             | Respons AI Plane                                                                                                                                     | Akses agent setelah peristiwa                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Percakapan dimulai                    | Sediakan aksi pencarian bawaan platform.                                                                                                             | Hanya pencarian untuk menemukan layanan. Daftar MCP dan instruksi skill instansi kosong.             |
| Agent mencari layanan                 | Kembalikan ID publik, nama, instansi, dan ringkasan kandidat yang relevan. Jika maksud warga ambigu, agent bertanya sebelum menawarkan satu layanan. | Akses tetap mengikuti skill aktif, jika ada.                                                         |
| Agent menawarkan layanan B            | Sebutkan nama layanan dan instansinya. Jika A sedang aktif, tanyakan apakah warga ingin beralih dari A ke B. Simpan satu tawaran tertunda.           | B masih berupa ringkasan publik. Warga tetap dapat melanjutkan A.                                    |
| Warga menolak B                       | Tutup tawaran.                                                                                                                                       | Pilihan sebelumnya tetap berlaku.                                                                    |
| Warga menyetujui B                    | Validasi tawaran dan aktifkan revisi B yang ditawarkan. Pergantian dari A ke B berlaku dalam satu transaksi.                                         | Pada giliran berikutnya, sertakan instruksi B serta tool yang diizinkan B. Pencarian tetap tersedia. |
| Warga selesai atau mengakhiri layanan | Kosongkan skill aktif dan batalkan tawaran yang masih tertunda.                                                                                      | Akses MCP instansi kembali kosong. Warga dapat mencari layanan berikutnya.                           |

## Tahapan implementasi

1. **Pisahkan pencarian dari pemuatan isi skill.** Gunakan katalog yang dibaca [loader skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts) sebagai sumber registry. Tambahkan pencarian berdasarkan nama dan deskripsi dengan cakupan layanan yang tersedia bagi percakapan. Proyeksikan hanya metadata publik ke hasil pencarian. Simpan URI resource, revisi, identitas koneksi, dan daftar tool di sisi platform. Petakan setiap revisi skill ke pasangan ID koneksi dan nama tool agar dua layanan pada satu server bisa mempunyai izin berbeda.
2. **Simpan pilihan warga per percakapan.** Catat skill dan revisi aktif, versi aktivasi, serta tawaran tertunda. Kaitkan keputusan warga ke ID tawaran, percakapan, dan revisi yang ditampilkan. Tambahkan jenis konfirmasi pemilihan layanan pada alur chat. Persetujuan pemilihan hanya membuka akses layanan. Persetujuan lampiran dan pengiriman pengajuan tetap memakai alurnya sendiri. Abaikan keputusan ganda atau kedaluwarsa. Jika B sudah berubah atau gagal dimuat, pertahankan pilihan sebelumnya dan jelaskan hasilnya ke warga.
3. **Batasi apa yang diberikan ke model.** Saat ini [runtime percakapan](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts) memuat koneksi dan katalog berdasarkan instansi serta merangkai instruksi dari entri katalog. Ubah penyusunan instruksi, daftar tool, dan akses `read_skill_resource` agar hanya memakai revisi aktif. Periksa juga prompt dan deskripsi tool bawaan yang menyebut layanan tertentu. Terapkan pilihan baru pada pemanggilan model berikutnya dengan riwayat percakapan yang sama.
4. **Terapkan izin di jalur eksekusi.** Gunakan pemetaan yang sama untuk menyaring tool di [loader MCP](../systems/platform/api/src/conversations/agent/agent-mcp.ts) dan memeriksa izin tepat sebelum panggilan dikirim ke instansi. Cakup panggilan SDK, pembacaan resource, dan operasi dari kartu review atau lampiran. Ikat operasi ke versi aktivasi agar panggilan lama yang mengantre ditolak setelah pergantian, termasuk ketika warga beralih dari A ke B lalu kembali ke A. Untuk transaksi yang sudah terkirim, pertahankan pencatatan hasilnya.
5. **Pertahankan progres antarpergantian.** Simpan referensi draf menurut percakapan dan layanan. Saat warga memilih kembali A, tampilkan progres yang masih berlaku setelah aktivasi A disetujui. Validasi ulang draf sebelum melanjutkan operasi. Setelah halaman dimuat ulang, pulihkan skill aktif dan tawaran tertunda dari status percakapan di server.

## Kriteria penerimaan

- Mulai percakapan baru dan periksa input model. Agent dapat mencari layanan, sementara instruksi instansi, skema tool MCP, nama server, dan daftar katalog lengkap tidak muncul.
- Aktifkan A, cari B, lalu tolak B. Tool A tetap dapat dipanggil sepanjang alur. Isi skill dan tool B baru diberikan setelah warga menyetujui tawaran B yang masih berlaku.
- Tempatkan A dan B pada satu koneksi MCP dengan satu tool bersama dan satu tool khusus per layanan. Setelah beralih ke B, tool bersama dan tool khusus B dapat dipakai. Panggilan langsung ke tool khusus A ditolak sebelum mencapai instansi.
- Kirim dua keputusan untuk tawaran yang sama dari dua tab, lalu coba gunakan kartu lama setelah pergantian. Hanya keputusan pertama yang sah berlaku dan kartu lama tidak dapat memicu transaksi.
- Kembali ke A dalam percakapan yang sama. Riwayat tetap terlihat dan draf A yang masih berlaku dapat dilanjutkan. Akhiri layanan, muat ulang halaman, lalu pastikan pencarian tersedia dan panggilan MCP instansi ditolak.

## Catatan implementasi

- Registry dan cakupan tool ada di `skill_tool_permissions`; sesi aktif dan tawaran tertunda disimpan di `agent_service_sessions` dan `agent_service_offers`.
- Aksi model: `search_services`, `offer_service`, dan `end_service`. Keputusan warga memakai giliran `service_selection` serta kartu prompt `service_offer`.
- Setiap operasi draf menyimpan `skill_id`, `skill_revision_id`, dan `activation_version`; pengiriman ditolak bila versi aktivasi atau revisi sudah berubah.
- Runtime hanya memuat satu revisi skill aktif untuk instruksi, resource, dan tool MCP. Tool tanpa URI skill diperlakukan sebagai tool bersama pada koneksi tersebut.
- Setelah halaman dimuat ulang, layanan aktif dan tawaran tertunda dipulihkan dari tabel sesi/tawaran dan `agent_workflow_snapshots`.
