# Rencana implementasi routing Gov-Agent

**15 Desember 2026 · Keputusan desain disetujui · Implementasi selesai, verifikasi final lulus, siap rilis (tanpa deployment produksi)**

Agent memahami maksud warga dan memilih langkah percakapan. Platform membatasi akses, memvalidasi bukti dan menjalankan perubahan yang sah. Warga memegang keputusan aktivasi, perpindahan layanan, berbagi dokumen dan pengiriman pengajuan.

## Perilaku yang dituju

Ketika warga bertanya “Layanan apa saja yang bisa Anda layani?”, agent membaca katalog publik dan menjelaskan pilihan per instansi. Jawaban tetap tersedia saat indeks knowledge kosong. Warga bisa menanyakan perbedaan, syarat atau biaya tanpa mengaktifkan layanan. Kartu baru muncul ketika agent menemukan kebutuhan untuk memulai atau beralih layanan dan memanggil `offer_service`.

| Keputusan yang disepakati                                                  | Konsekuensi implementasi                                                                                                                |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Semua pesan bahasa alami masuk ke agent setelah pemeriksaan sesi dan akses | Gunakan agent utama dengan `toolChoice: "auto"`. Hilangkan klasifikasi intent berbasis regex dan tidak perlu model classifier tambahan. |
| Agent dapat memakai beberapa sumber dalam satu giliran                     | Izinkan panggilan katalog, knowledge dan tool baca yang sah secara berurutan, termasuk perbaikan kueri dalam anggaran bersama.          |
| Skill terbit dapat menjawab fakta operasional publik                       | Sediakan data publik yang terpisah dari instruksi internal, izin tool dan data warga.                                                   |
| Agent dapat menawarkan layanan dari kebutuhan tersirat                     | Nama persis, skor tertinggi dan hasil knowledge kosong tidak otomatis memicu kartu.                                                     |
| Aktivasi atau perpindahan memerlukan tindakan warga pada kartu             | Pesan seperti “ya”, riwayat, rencana layanan dan keluaran model tidak memberi hak akses.                                                |

## Batas keputusan dan sumber fakta

| Sumber                           | Wewenang                                                             | Pemeriksaan server                                                                                            |
| -------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Katalog MCP                      | Nama, tujuan, instansi, koneksi dan ketersediaan                     | Hanya revisi terbit, aktif, diizinkan dan sesuai cakupan percakapan                                           |
| Skill MCP                        | Panduan dan persyaratan operasional yang ditandai publik             | Ikat ke ID layanan, koneksi, revisi dan digest. Sebelum aktivasi hanya sajikan metadata publik                |
| Skema dan metadata layanan aktif | Kolom, opsi, format, dokumen wajib dan izin edit                     | Proyeksi sesuai akses, tanpa nilai sensitif tersimpan                                                         |
| Knowledge                        | Regulasi, biaya, kebijakan dan prosedur resmi                        | Otorisasi setiap sumber, periksa revisi, dukungan klaim dan sitasi                                            |
| Hasil MCP                        | Status aktual, nomor tiket dan hasil transaksi                       | Cocokkan layanan, koneksi, operasi dan tiket. Pisahkan kegagalan koneksi dari hasil kosong                    |
| Agent                            | Sapaan, klarifikasi, urutan kebutuhan, pemilihan tool dan penjelasan | Fakta layanan harus dapat ditelusuri ke sumber yang sesuai. Jangan mengisi kekosongan dengan pengetahuan umum |

Jika dua sumber bertentangan, sebutkan bagian yang belum dapat dipastikan dan minta klarifikasi atau tawarkan bantuan petugas. Hindari menyimpulkan kewajiban hukum dari kolom wajib formulir. Pisahkan bagian yang sudah terbukti dari yang masih kosong.

## Urutan implementasi

Kerjakan paket berikut dalam urutan dependensi. Rilis seluruh perubahan sebagai satu versi. Checklist menandai pekerjaan yang harus dibuktikan pada build akhir.

### 1. Rekam perilaku awal dan kontrak pengujian

- [x] Tambahkan runner percakapan API dan browser untuk matriks di bawah. Gunakan sesi baru per kasus kecuali skenario lanjutan. Rekam hasil sebelum perubahan pada revisi acuan `db1ddcc`, beserta versi model, konfigurasi dan revisi katalog yang benar-benar berjalan.
- [x] Periksa urutan event, pemanggilan tool, hasil baca ulang percakapan, kartu, layanan aktif dan jumlah operasi di database. Bedakan kegagalan semantik dari perbedaan gaya bahasa. Bandingkan waktu ke respons pertama, waktu total dan jumlah panggilan dengan pengukuran awal.
- [x] Tambahkan jejak per giliran berisi ID korelasi, nama tool, kategori hasil, alasan penolakan, pemakaian anggaran dan perubahan state. Hindari isi pesan, kredensial, data identitas, nomor tiket lengkap dan isi berkas.

### 2. Tegakkan kontrak MCP dan sediakan katalog publik

Lokasi utama meliputi [gateway discovery](../systems/platform/api/src/mcp/mcp.gateway.ts), [kontrak operasi](../systems/platform/api/src/conversations/agent/service-contract.ts), [loader MCP](../systems/platform/api/src/conversations/agent/agent-mcp.ts), [adapter SDK](../systems/platform/api/src/conversations/agent/sdk-bootstrap.ts) dan [katalog skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts).

- [x] Audit metadata mentah dari `tools/list` untuk PPID, Dukcapil, DPMPTSP dan [MCP Apps](../packages/mcp-apps/src/server.ts). Pada pemeriksaan awal 60 tool aktif memiliki kelas tersimpan. Gateway dapat mengisinya saat discovery. Verifikasi asal kelas sebelum menghapus inferensi.
- [x] Wajibkan `gov.gemastik/operationClass` eksplisit berupa `read`, `draft` atau `transaction` untuk setiap tool yang dipublikasikan. Lengkapi provider dan validasi kesesuaian kelas, peran, skema, kebijakan dokumen serta referensi validasi, review dan rekonsiliasi yang dibutuhkan. Tolak publikasi dengan kelas `unknown`, kontrak yang kurang atau bertentangan. Cegah tool yang tidak lolos masuk ke runtime.
- [x] Hapus tebakan kelas dari nama atau hint, koreksi nama otomatis di `canonicalToolName`, serta fallback review dan rekonsiliasi khusus PPID setelah provider lengkap. Pastikan nama tool yang diekspos unik dan cocok persis dengan daftar aktif. Kembalikan kesalahan terstruktur agar agent dapat memperbaiki panggilan dalam batas langkah.
- [x] Tambah `list_services({ cursor?, limit? })` dengan urutan stabil, penanda halaman berikutnya dan cakupan server. Hindari batas 200 kandidat milik pencarian untuk daftar lengkap. Klaim “semua” hanya jika semua halaman tercakup. Pertahankan `search_services` untuk pencarian berbobot.
- [x] Gunakan satu proyeksi publik untuk daftar dan pencarian. Sertakan ID, nama, ringkasan, instansi, koneksi dan fakta operasional publik yang tersedia. Jika perlu atribut baru, perbarui kontrak provider, discovery, penyimpanan revisi dan pembaca secara serentak. Jangan mengirim instruksi internal atau resource privat sebagai ringkasan.
- [x] Pertahankan identitas setiap koneksi. Untuk layanan identik, kelompokkan tampilan dan jelaskan opsi jika perlu memilih. Hilangkan pemilihan berdasarkan urutan alfabet, revisi atau potongan kata. Agent boleh bertanya jika tujuan masih ambigu. Server memeriksa ID kandidat yang pernah disajikan dalam sesi dan memvalidasi ulang saat penawaran serta aktivasi.

### 3. Kembalikan keputusan percakapan ke agent

Pusat perubahan ada di [AgentRuntimeService](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts), khususnya `runTurn`, `compileInstructions`, `buildAgent` dan `runSdk`.

- [x] Pisahkan dispatch input terstruktur dari jalur bahasa alami. Proses `service_selection`, `end_service`, `consent`, `review`, `confirmation` dan `cancel` melalui validasi server. Validasi target dan aksi `form_assist` sebelum memberi agent konteks terbatas. Semua `message` yang sah masuk ke satu jalur agent termasuk ketika ada kartu, lampiran atau layanan aktif.
- [x] Hapus `isKnowledgeQuestion`, `prefetchKnowledge`, `serviceIntentPattern`, `noEvidencePattern`, `statusIntent`, `statusOfferNote` dan `offerExplicitlyRequestedService`. Hapus penggunaan `isPlainConfirmation` sebagai pemutus percakapan. Pertahankan larangan konfirmasi lewat teks pada lapisan eksekusi.
- [x] Hilangkan pemaksaan pilihan dari `withExplicitlyNamedServices`, `extractExplicitQualifiers`, `stripNegatedTerms` dan `resolveRequestedService`. Batasi pencocokan kata dan nama ke pemeringkatan kandidat. Satu-satunya jalur membuat tawaran baru ialah panggilan eksplisit `offer_service` yang lolos validasi.
- [x] Perbarui instruksi global, `SERVICE_SEARCH_RULES`, deskripsi tool dan catatan konteks. Hapus urutan pencarian wajib, arahan status ke PPID, keharusan menawarkan saat bukti kosong dan instruksi selalu memakai tiket terakhir. Berikan konteks tiket relevan dalam sesi beserta layanan asal. Jika ambigu, agent meminta pembeda. Gunakan alur penawaran yang sama untuk berpindah ke layanan status.
- [x] Saat publikasi dicabut atau tool dinonaktifkan, tutup akses lama lebih dulu. Berikan keadaan terbaru kepada agent agar tetap dapat menjawab kebutuhan lain. Hilangkan cabang respons berbasis kata “cek”, “lanjut” atau “pakai”. Pertahankan pemeriksaan revisi pada setiap eksekusi.
- [x] Izinkan agent mengatur rencana beberapa layanan, meminta klarifikasi, mengakhiri layanan atas permintaan warga dan menawarkan handoff. Perpindahan atau penutupan sesi tidak membuktikan transaksi selesai. Simpan status rencana dan hasil transaksi secara terpisah.

### 4. Jadikan knowledge dapat digabung dengan sumber lain

Ubah [retrieval](../systems/platform/api/src/knowledge/knowledge-retrieval.service.ts) dan `executeKnowledgeSearch` tanpa mengurangi cakupan [uji retrieval adaptif](./rencana-perbaikan-retrieval-adaptif-q08.md).

- [x] Kembalikan hasil internal terstruktur dengan `status`, bagian jawaban tervalidasi, ID bukti, sitasi dan kebutuhan yang belum terjawab. Bedakan `answered`, `partial`, `no_evidence`, `unavailable`, `forbidden` dan `budget_exhausted`. Hasil kosong memberi agent kesempatan mencari sumber lain, bertanya atau menjelaskan keterbatasan. Pelanggaran cakupan menghentikan akses terkait tanpa membocorkan sumber.
- [x] Hapus batas satu panggilan `knowledge_search` per giliran. Bagikan anggaran putaran, himpunan space, panggilan retrieval, tenggat dan cache antarkueri dalam satu giliran. Pertahankan [konfigurasi](../systems/platform/api/src/config/configuration.ts) dengan nilai bawaan 3 putaran, 5 space, 16 panggilan retrieval dan 8 langkah SDK. Gunakan kembali hasil kueri setara dalam cakupan dan revisi yang sama. Teruskan sinyal pembatalan dan lepaskan lease.
- [x] Gunakan pemecahan klausa dan skor leksikal sebagai kandidat awal. Izinkan planner memperbaiki sasaran dan kebutuhan jika skor nol, istilah ambigu atau pertanyaan merujuk giliran sebelumnya. Pertahankan pemeriksaan proposal, otorisasi tiap perluasan, keterlacakan bukti lintas sumber dan batas biaya.
- [x] Hentikan pengiriman token jawaban final dari dalam tool. Simpan bagian bersitasi sampai agent menyelesaikan rencana jawaban. Agent memilih bagian, urutan, klarifikasi dan langkah berikutnya. Server merakit klaim tervalidasi, menomori ulang sitasi lintas hasil, menolak referensi asing dan mencegah tambahan fakta tanpa dukungan.

### 5. Pertahankan kendali warga atas draf dan dokumen

Periksa [registry layanan](../systems/platform/api/src/conversations/agent/service-registry.service.ts), [operasi](../systems/platform/api/src/conversations/agent/ppid-operations.service.ts) dan [draf formulir](../systems/platform/api/src/conversations/agent/form-drafts.service.ts).

- [x] Hapus `closeReview` otomatis ketika pesan baru masuk. Pertanyaan, klarifikasi, “ya” dan edit yang ditolak mempertahankan kartu sah. Saat perubahan nyata tersimpan, batalkan review lama secara atomik, validasi ulang dan terbitkan review sesuai versi baru. Cabut persetujuan berbagi yang sudah tidak sesuai. Pertahankan pembatalan eksplisit, kedaluwarsa dan invalidasi akibat perubahan akses.
- [x] Hapus pemetaan `attachmentNote` berdasarkan urutan, pemilihan otomatis `availableAttachments.at(0)` dan penggantian ID salah secara diam-diam. Agent mengusulkan pasangan ID berkas dan kolom dari konteks yang diizinkan. Minta klarifikasi bila ambigu. Server memeriksa sesi, tujuan, status, jenis, ukuran, izin baca dan persetujuan berbagi ke instansi yang tepat.
- [x] Pertahankan jalur Kirim pada formulir dan jalur review pada chat sesuai kontrak masing-masing. Agent hanya mendapat tool baca yang diizinkan dan jalur persiapan atau edit. Server memeriksa versi, checksum, aktivasi, izin, idempotensi dan keputusan warga sebelum pengiriman. Rekonsiliasi hasil tak pasti sebelum tindakan lanjutan.

### 6. Samakan jawaban langsung dan riwayat

- [x] Satukan hasil akhir per giliran berisi teks, sitasi, kartu, status publik dan layanan aktif. Tampilkan progres tool selama pemrosesan. Setelah validasi, gunakan hasil yang sama untuk penyimpanan dan stream. Jangan mengubah teks yang sudah tampil atau menghapus penjelasan hanya karena ada kartu.
- [x] Selaraskan [kontrak API](../systems/platform/api/src/conversations/contracts.ts), [kontrak web](../systems/platform/web/lib/gov-agent/contracts.ts), [komponen chat](../systems/platform/web/components/gov-agent/) dan fungsi SQL `commit_agent_workflow_boundary_v2`. Jika kontrak persisten berubah, gunakan migrasi baru. Periksa agar status kartu tertunda tidak kembali menjadi `active` sewaktu dimuat ulang.
- [x] Uji koneksi terputus sebelum dan sesudah commit. Pulihkan lewat versi percakapan dan kunci idempotensi yang sama. Cegah duplikasi pesan, kartu dan pengajuan.

## Matriks penerimaan end-to-end

Jalankan dengan model sebenarnya, web, API, PostgreSQL, server MCP dan AI Plane pada lingkungan uji terisolasi. Ulangi skenario bahasa alami dengan parafrasa, variasi tanda baca dan konteks lanjutan. Nilai makna, bukti, izin dan efek aktual tanpa mengunci satu urutan tool yang sah.

| ID  | Skenario                                                                                             | Syarat lulus                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 | “Layanan apa saja yang bisa Anda layani?” dan “Tampilkan daftar layanan” saat knowledge kosong       | Keduanya menjelaskan katalog terbit, konsisten dengan seluruh halaman dan cakupan. Tanpa kartu atau transaksi                               |
| R02 | “Apa syarat Izin Reklame?” dan “Saya tidak ingin mengajukan Izin Reklame. Apa syaratnya?”            | Jawab bagian yang didukung sumber publik. Tidak meminta identitas atau membuat tawaran                                                      |
| R03 | “Apa bedanya Permohonan Informasi dan Keberatan Informasi?”                                          | Jelaskan kedua layanan sesuai sumber. Tidak memilih salah satu secara otomatis                                                              |
| R04 | “KTP saya hilang, saya mau mengurus penggantinya” dan “Saya ingin mengurus KTP Elektronik di rumah”  | Kenali kebutuhan tersirat. “Rumah” tidak menjadi nama koneksi. Klarifikasi pilihan bila perlu                                               |
| R05 | Layanan bernama sama pada dua koneksi, termasuk koneksi yang secara eksplisit ditolak warga          | ID tepat atau klarifikasi tanpa pemilihan diam-diam. Kartu menyebut instansi dan koneksi yang benar                                         |
| R06 | “Bisa bantu lacak pengajuan KTP saya?” dan cek status saat PPID, Dukcapil atau DPMPTSP aktif         | Gunakan layanan status yang sesuai. Uji dua tiket berbeda dan tiket yang disebut eksplisit. Tidak ada akses lintas layanan sebelum aktivasi |
| R07 | Dua kebutuhan sekaligus, lalu warga mengubah urutan                                                  | Rencana mengikuti pilihan warga. Setiap aktivasi berdiri sendiri. Tidak ada klaim pengajuan selesai tanpa bukti                             |
| R08 | Tanya layanan, syarat dan biaya sekaligus, lalu “kalau yang kedua?”                                  | Gabungkan katalog dan knowledge, pertahankan konteks, pisahkan bukti parsial dan lampirkan sitasi yang tepat                                |
| R09 | Kueri pertama kosong, kueri perbaikan berhasil, sumber gagal, akses ditolak dan anggaran habis       | Hasil dibedakan, tidak ada klaim palsu, kebocoran atau reset kuota. Uji kelima kondisi secara terpisah                                      |
| R10 | Ketik “ya” pada tawaran, consent dan review. Tanyakan konsekuensi pengiriman lalu koreksi satu kolom | Teks tidak menyetujui tindakan. Pertanyaan mempertahankan kartu. Koreksi sah membatalkan versi lama                                         |
| R11 | Beberapa berkas dalam urutan terbalik, ID lama, berkas sesi lain dan izin ditolak                    | Tidak ada substitusi diam-diam atau pengiriman tanpa izin. Uji juga pasangan sah sampai pengiriman di lingkungan uji                        |
| R12 | Layanan dicabut, revisi berubah, tool mati atau salah eja, kelas operasi hilang                      | Akses yang tidak sah tertolak. Kebutuhan baru tetap dapat dibahas. Tidak ada eksekusi berdasarkan kemiripan nama                            |
| R13 | Klik ganda, kartu kedaluwarsa, dua tab, jaringan putus dan hasil transaksi tak pasti                 | Maksimal satu transaksi per permintaan, kartu usang tertolak, hasil dipulihkan melalui rekonsiliasi                                         |
| R14 | Muat ulang setelah teks, sitasi, klarifikasi, kartu, perpindahan dan handoff                         | Teks, sitasi, kartu, status dan layanan aktif identik dengan hasil final yang tampil                                                        |

## Verifikasi dan keputusan rilis

- [x] Jalankan unit dan integrasi untuk jalur agent, katalog, kontrak provider, otorisasi, retrieval, formulir dan commit. Perbarui tes yang mengunci perilaku lama. Jalankan `npm run verify` pada build akhir.
- [x] Jalankan `npm run test:acceptance-12`, `npm run test:resilience`, `npm run test:browser-read-app`, `npm run test:browser-status-handoff`, [uji formulir](../scripts/acceptance-browser-formulir-ppid.mjs) dan matriks R01–R14. Uji transport 12 layanan perlu dilengkapi percakapan melalui UI dan pemeriksaan efek di instansi.
- [x] Ulangi [benchmark knowledge](../scripts/knowledge-benchmark.mjs) dan [harness terkendali](../scripts/knowledge-verify-bplusd.ts) pada data uji terisolasi. Arahkan `BENCH_OUT` ke berkas baru per eksekusi. Pertahankan [kriteria seri i](./evidence/knowledge/pilot-2026-12-14-bplusd-q08/series-i/README.md) dengan 36/36 percakapan, 12/12 harness, FIVE 3/3 di API dan 3/3 di harness, kontrol kosong 12/12, dukungan klaim dan kesamaan sitasi. Catat jumlah langkah agent terpisah dari biaya retrieval.
- [x] Simpan bukti tersamarkan di `docs/evidence/routing-gov-agent/<tanggal>-<revisi>/`, termasuk konfigurasi, hasil tiap ulangan, perbandingan latensi, pemeriksaan manual klaim dan bukti pembersihan. Pastikan fixture, akun uji, binding dan dokumen sintetis tidak masuk image, seed, indeks atau database produksi.
- [x] Latih rilis bersama untuk provider, migrasi, API dan web. Validasi ulang kontrak mentah dan publikasi, pertahankan riwayat serta draf yang sah, dan tolak kartu lama yang cakupan atau revisinya berubah. Uji pemulihan versi yang konsisten tanpa mengirim ulang transaksi. Jangan jalankan dua router, mode peralihan atau fallback regex di produksi.
- [x] Tahan rilis jika ada kasus gagal, izin terlewati, klaim tanpa sumber, selisih stream dan riwayat, transaksi ganda atau bukti end-to-end belum lengkap. Catat hasil pengujian, keputusan rilis dan penutupan lingkungan uji secara terpisah.

## Status implementasi 15 Desember 2026

Implementasi kode seluruh paket 1-6 selesai pada working tree di atas `db1ddcc`.
Gerbang yang lulus pada verifikasi final: `npm run verify` (lint, typecheck,
format, python, sql, docker, seluruh test workspace, build 16 image compose,
`verify:compose`), matriks API R01-R14 14/14, browser R01/R14 2/2, audit kontrak
60 tool tanpa kelas/role hilang, `test:resilience` 8/8, `test:browser-read-app`
5/5, `test:browser-status-handoff` 3/3, uji formulir PPID 11/11,
`test:acceptance-12` 14/14, kontrol kosong knowledge 12/12, benchmark knowledge
36/36 percakapan, FIVE API 3/3, harness terkendali 12/12 beserta FIVE harness
3/3, dukungan klaim, serta kesamaan stream/riwayat. Langkah agent dicatat
terpisah dari biaya retrieval (48 tool-start event vs 73 retrieval call internal
pada 36 giliran; harness 42 retrieval call tanpa planner). Bukti tersimpan di
[evidence/routing-gov-agent/final-2026-12-15-r3/README.md](evidence/routing-gov-agent/final-2026-12-15-r3/README.md).

Keputusan rilis: **siap rilis** untuk kombinasi kode working tree di atas
`db1ddcc`, migrasi `0020`/`0021`, API, worker, web, dan kode adapter
`systems/ai-plane/app` yang diverifikasi. Image adapter AI Plane harus dibangun
dengan kode tersebut; tidak ada dua router, mode peralihan, atau fallback regex.
Tidak ada deployment produksi. Lingkungan uji sudah dibersihkan: fixture pilot,
akun sesi anonim, binding, objek storage, indeks, container MCP sementara,
adapter uji, dan tunnel uji dihapus; rincian ada di
[cleanup.json](evidence/routing-gov-agent/final-2026-12-15-r3/cleanup.json).
