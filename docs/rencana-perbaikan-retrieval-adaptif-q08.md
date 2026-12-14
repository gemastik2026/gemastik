# Rencana perbaikan retrieval adaptif Q07, Q08, dan Q05

**14 Desember 2026 · Seri i siap rilis.** Pertahankan B + D adaptif sebagai satu-satunya jalur jawaban warga. Target perbaikan adalah menemukan bukti untuk setiap langkah yang diminta dalam batas 3 putaran, 5 space, dan 16 panggilan retrieval. Jangan menaikkan kuota, melonggarkan evaluator, menambahkan aturan untuk nama fixture, atau mengembalikan pemilih mode.

**Cakupan pekerjaan** · Perbaiki retrieval, rapikan kode produksi, verifikasi build final, arsipkan bukti, lalu bersihkan lingkungan uji. Pekerjaan belum selesai hanya karena Q08 lulus. Catat kesiapan kode, keputusan rilis, dan penutupan lingkungan sebagai tiga hasil terpisah.

## Hasil verifikasi terbaru

[Seri i](evidence/knowledge/pilot-2026-12-14-bplusd-q08/series-i/README.md) menutup seluruh gerbang. Revisi produksi `8c5a793` dan evaluator `4fcb4e1` menghasilkan Q08 3/3, harness 12/12, FIVE 3/3, kontrol kosong 12/12 dan percakapan penuh 36/36. Revisi `7e6e02b` hanya memperbaiki komentar dan menghasilkan JavaScript identik. Peninjau manusia mengonfirmasi semua klaim bertanda. Lingkungan telah ditutup dengan `activeTargets: 0`. Tidak ada deployment produksi.

- [x] Isolasi negasi per pernyataan bersitasi, periksa sumber dan revisi tiap unsur, lalu uji kasus positif dan negatif.
- [x] Jalankan ulang gerbang pada API, worker dan adapter yang cocok. Arsipkan jejak, hasil tinjauan, pemeriksaan ulang dan bukti penutupan.

### Riwayat seri h

Kandidat seri `h` menyelesaikan Q07 dalam dua panggilan, Q08 dalam tiga, dan FIVE dalam lima pada setiap ulangan harness. Jejak Q08 menghubungkan pencarian Dukcapil ke M2 dan pencarian Platform ke D2. Ketiga ulangan Q07 hanya mengunjungi DPMPTSP dan Dukcapil. Kontrol kosong lulus 12/12 setelah perbaikan jawaban saat bukti kosong. Uji awal API lulus untuk Q01, Q08, dan Q10. Seri h lulus 36/36 percakapan penuh. Rilis ditahan karena evaluator harness menerima 11/12 jawaban, termasuk 2/3 Q08. Sesi f, g, dan h ditutup dengan `activeTargets: 0`. [Bukti dan identitas build](evidence/knowledge/pilot-2026-12-14-bplusd-q08/README.md)

## Situasi sebelum perbaikan

[Pembersihan pilot lama](evidence/knowledge/cleanup-2026-12-14/README.md) sudah selesai dengan `activeTargets: 0`. [Koreksi evaluator](evidence/knowledge/pilot-2026-12-13/koreksi-evaluasi.md), konsolidasi bukti, dan refaktor satu jalur sudah ada di workspace. Lingkungan verifikasi seri `f` merupakan sesi terpisah yang saat itu masih aktif. Hasil pengujian sebelum perubahan terakhir belum membuktikan kesiapan build terbaru.

Skenario ini memakai [dokumen sintetis](quality/benchmark-knowledge-pilot.json). Q07 dan Q08 berangkat dari pertanyaan tentang izin reklame Lazuardi saat alamat identitas belum diperbarui. Dalam uji terkendali, router tes hanya boleh memilih DPMPTSP pada putaran awal. Setiap sumber berikutnya harus dapat ditelusuri ke bukti yang ditemukan.

| Langkah       | Fakta yang perlu dijawab                                                    | Q07               | Q08   |
| ------------- | --------------------------------------------------------------------------- | ----------------- | ----- |
| M2 · DPMPTSP  | Selesaikan pembaruan alamat Seruni di Dukcapil sebelum mengajukan izin.     | Wajib             | Wajib |
| D2 · Dukcapil | Lampirkan bukti digital Kenari.                                             | Cukup sampai sini | Wajib |
| P2 · Platform | Untuk mendapatkan Kenari, buka Brankas Uji, pilih Kenari, lalu tekan Unduh. | Tidak diminta     | Wajib |

Q05 menguji kebutuhan independen. Formulir pindah, izin reklame **reguler**, dan pelacakan portal memerlukan D1, M1, dan P1. Temuan lima dokumen dalam jawabannya tidak sama dengan skenario `FIVE` yang memang membutuhkan lima space. Penyebutan Seruni pada jalur khusus tidak membuktikan kewajiban pada jalur reguler.

### Bukti sebelum perbaikan

- [Seri e](evidence/knowledge/pilot-2026-12-14-bplusd-e/README.md) mencatat kontrol kosong 12/12, lima sumber 3/3, dan [35/36 percakapan penuh](evidence/knowledge/pilot-2026-12-14-bplusd-e/summary-bplusd-e-v1.json) lulus. Satu kegagalan terjadi pada Q08. Delapan respons ditandai untuk tinjauan manusia.
- **Perbedaan pencatatan seri e.** Narasi menyebut rantai Q08 terkendali lengkap 1/3. [Diagnostik mentah](evidence/knowledge/pilot-2026-12-14-bplusd-e/controlled-diagnostics.json) mencantumkan M2, D2, P2 pada ulangan 1 dan 3, sehingga keberadaan tiga sitasi adalah 2/3. Periksa dukungan tiap klaim dan urutan penemuan sebelum menyatakan jumlah rantai yang lulus. Urutan sitasi saja tidak membuktikan urutan pencarian.
- **Seri f** menggunakan perubahan yang mengizinkan kunjungan ulang, memperluas pencocokan nama instansi, mempertahankan bukti dari beberapa sumber, dan menambahkan kueri judul pada pemicu langsung. Sumber angka berikut adalah `.data/bplusd-verify/run-2026-12-14f/controlled-diagnostics-5.json` di workspace lokal. Arsipkan salinan tersamarkan sebelum membersihkan sesi.

| Kasus seri f | Panggilan retrieval per percobaan | Putaran | Space | Hasil                                                                             |
| ------------ | --------------------------------: | ------: | ----: | --------------------------------------------------------------------------------- |
| Q01–Q03      |                                 3 |       1 |     1 | Ketiganya berhenti dengan `evidence_enough`.                                      |
| FIVE         |                                14 |       1 |     5 | Lima sumber wajib ditemukan. Runner terpisah lulus 3/3.                           |
| Q07          |                                15 |       2 |     2 | D2 disitir 3/3. Hanya satu panggilan tersisa.                                     |
| Q08          |                                16 |       2 |     2 | P2 disitir 0/3. Semua berhenti dengan `call_budget` sebelum menjangkau platform.  |
| Q05          |                                16 |       2 |     5 | Ketiga sumber wajib disitir 3/3, tetapi seluruh percobaan mencapai `call_budget`. |

Semua baris di atas mencatat `plannerCalls=0`. Pencarian lanjutan dapat dipicu langsung oleh dokumen. Jadi kegagalan Q08 terjadi sebelum perencana model dipanggil. Seri `f` belum memiliki hasil 36 percakapan penuh pada perubahan terakhir.

## Diagnosis yang harus dibuktikan

Di [KnowledgeRetrievalService](../systems/platform/api/src/knowledge/knowledge-retrieval.service.ts), satu kebutuhan mewakili satu klausa pertanyaan. M2 dapat dikaitkan dengan beberapa klausa dan semuanya menunjuk ke Dukcapil.

1. **Panggilan berulang.** Daftar `direct` dibentuk per kebutuhan dan alias. Kunci `attempted` memasukkan ID kebutuhan. Dua pencarian dengan teks dan tujuan sama dapat dianggap berbeda. Setiap pemicu mencoba hingga tiga judul. Pola tiga panggilan awal ditambah empat klausa × tiga judul cocok dengan 15 panggilan Q07. Untuk lima klausa Q08, potensi 18 panggilan melewati batas 16. Ini hipotesis yang perlu jejak per panggilan.
2. **Pemicu muncul kembali.** Setelah pencarian, `retrieveForTargets` memindai ulang bukti lama. Alias yang baru dilepas dari `missing` dapat ditambahkan kembali oleh pemicu yang sama. Sebaliknya, menghapus alias ketika hasil kosong bisa menyembunyikan kebutuhan yang belum terjawab.
3. **Kecukupan bukti belum terpisah dari status pencarian.** Menyelesaikan kunjungan ke Dukcapil belum membuktikan bahwa D2 ditemukan. Hilangnya pemicu juga belum membuktikan semua fakta yang diminta sudah tersedia. Periksa khusus penyebutan platform yang dapat lolos lewat kecocokan nama meski warga tidak meminta cara memperoleh dokumen.
4. **Bukti bisa hilang sesudah pencarian.** Periksa tahap pengambilan, pemeringkatan, pemilihan konteks, sintesis, dan sitasi secara terpisah. Satu eksperimen sementara yang memangkas pencarian judul hanya menyitir M2 pada percobaan pertama Q07. Eksperimen itu dihentikan dan editnya dikembalikan. Jangan memakai hasil parsial ini sebagai skor seri baru atau bukti bahwa D2 tidak pernah diambil.

## Tahapan perbaikan

### 1. Rekam biaya dan lokasi hilangnya bukti

- [x] Perluas [harness terkendali](../scripts/knowledge-verify-bplusd.ts) dengan jejak khusus tes per panggilan. Rekam putaran, alias tujuan, ID kebutuhan gabungan, ID bukti pemicu, jenis kueri, sidik jari kueri, sisa kuota sebelum dan sesudah, serta ID fixture yang diperoleh. Simpan juga ID yang lolos pemeringkatan, masuk konteks, dan akhirnya disitir. Hindari teks warga, kredensial, dan kunci workspace.
- [x] Tambahkan uji gagal lebih dahulu di [pengujian federasi](../systems/platform/api/test/unit/knowledge-federated.test.ts). Gunakan empat dan lima klausa yang merujuk ke bukti sama, dua judul mirip per space, dan pengalih D1. Simulasikan pencarian pertama yang hanya menghasilkan D1 lalu pencarian terarah yang menghasilkan D2.
- [x] Rekam hasil awal sebelum mengubah strategi. Pakai fixture, model, dan anggaran yang sama agar dampak setiap perubahan dapat dipisahkan.

### 2. Gabungkan pekerjaan yang sama dan prioritaskan cabang baru

- [x] Bentuk satu pekerjaan per pasangan bukti pemicu dan space tujuan. Gabungkan ID kebutuhan yang bergantung padanya. Untuk kueri fisik identik dalam generasi yang sama, gunakan kembali hasil tervalidasi dan kaitkan dengan kebutuhan tambahan. Jangan sekadar melewati panggilan hingga hubungan bukti hilang.
- [x] Catat pemicu yang sudah diproses secara terpisah dari fakta yang sudah terjawab. Jangan membuka kembali pemicu lama saat memindai bukti. Izinkan kunjungan ulang dengan lease yang sama apabila bukti baru mengarahkan ke fakta berbeda. Uji siklus A → B → A dan dua cabang independen.
- [x] Beri setiap target relevan satu kesempatan sebelum mencoba variasi judul. Pilih judul yang paling dekat dengan fakta yang dicari. Jika hasil pertama tidak mendukung fakta itu, coba kueri alternatif yang berbeda dan terarah selama anggaran cukup. Dahulukan petunjuk ke sumber berikutnya daripada menghabiskan sisa kuota untuk sinonim atau judul lain.
- [x] Uji dampak penggabungan pemicu sebelum mengubah pencarian awal. Jika Q05 atau FIVE masih mendekati batas, ukur berapa kueri judul awal yang menambah bukti relevan. Lewati kueri tambahan untuk kebutuhan yang sudah didukung. Pertahankan batas global yang sama, termasuk saat beberapa panggilan dijadwalkan serentak.

### 3. Hentikan pencarian berdasarkan fakta yang diminta

- [x] Untuk Q07, setelah lampiran terbukti, penyebutan kanal unduh saja tidak membuka pencarian baru. Untuk Q08, kaitkan “bagaimana mendapatkannya” dengan lampiran yang ditemukan di D2. Tetap buka kebutuhan cara memperoleh sampai ada bukti langkahnya. Gunakan hubungan semantik yang dapat diuji dengan parafrasa dan nama layanan lain.
- [x] Untuk Q05, periksa kesesuaian ruang lingkup dokumen dengan jalur reguler. Abaikan prasyarat khusus jalur lain. Jangan menyatakan langkah wajib hanya karena istilahnya mirip.
- [x] Gunakan `evidence_enough` hanya ketika fakta yang diminta didukung. Bedakan tidak ada kemajuan, kuota habis, batas waktu, dan kegagalan dependensi. Jika P2 sengaja ditiadakan, jawaban harus menjelaskan keterbatasan tanpa mengarang langkah atau menyitir dokumen pengalih.
- [x] Pastikan bukti prasyarat dan prosedur relevan tetap muat dalam batas karakter dan jumlah potongan. Uji sitasi per klaim lewat [aturan evaluator](quality/benchmark-knowledge-pilot.evaluation.json). Hindari menambahkan kutipan yang tidak relevan hanya untuk memenuhi daftar sumber.

### 4. Bersihkan dan finalisasi kode produksi

Lakukan setelah regresi Q05, Q07, dan Q08 memiliki tes yang dapat diulang. Pisahkan perubahan algoritme dari refaktor agar dampaknya dapat ditelusuri. Selesaikan tahap ini **sebelum** mengambil angka verifikasi final.

- [x] **Satu jalur B + D.** Audit [layanan retrieval](../systems/platform/api/src/knowledge/knowledge-retrieval.service.ts), [runtime agen](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts), [kontrak](../systems/platform/api/src/lightrag/lightrag.contracts.ts), dan konfigurasi deployment. Hapus sisa pemilih mode, percabangan mati, impor, tipe, dan opsi yang tidak dipakai. Pastikan `KNOWLEDGE_RETRIEVAL_MODE` dan `KNOWLEDGE_INITIAL_SPACES` tidak dapat mengubah perilaku aplikasi. Pertahankan label historis di arsip dan kompatibilitas layanan lain.
- [x] **Pisahkan kode uji.** Simpan pemaksaan rute awal, identitas fixture, penanda sintetis, dan jejak rinci hanya di harness atau tes. Pastikan [modul produksi](../systems/platform/api/src/knowledge/knowledge.module.ts) tidak memasang router terkendali. Tidak boleh ada percabangan berdasarkan Q07, Q08, nama dokumen uji, slug lingkungan, atau header benchmark. Uji parafrasa dan pergantian nama instansi dengan data berbeda.
- [x] **Satukan aturan yang tersebar.** Pisahkan tanggung jawab penjadwalan dan deduplikasi kueri, penghitungan anggaran, penilaian kecukupan, pemilihan konteks, dan penyusunan sitasi menjadi fungsi atau modul yang dapat diuji langsung. Pertahankan satu pemilik anggaran per permintaan. Semua pencarian awal, judul, pemicu langsung, dan usulan perencana harus melewati pemeriksaan kuota yang sama.
- [x] **Tutup jalur kegagalan.** Pastikan pembatalan menghentikan pekerjaan yang mengantre dan tidak memulai panggilan baru. Uji pelepasan seluruh lease, timer, serta slot concurrency saat sukses, timeout, pembatalan, dan kegagalan pemuatan manifest. Periksa kembali batas karakter dan jumlah potongan setelah bukti pendukung ditambahkan. Pertahankan validasi izin, generasi, dan sitasi sebelum keluaran pertama.
- [x] **Rapikan jawaban dan log.** Hilangkan catatan keterbatasan ganda, kutipan yang tidak mendukung klaim, instruksi internal yang muncul di jawaban, log debug sementara, dan cetakan isi permintaan. Pertahankan metrik jumlah panggilan, alasan berhenti, latensi, kegagalan dependensi, serta penggunaan fallback. Uji agar percakapan hanya menghasilkan satu jawaban dan sitasi yang sama setelah dimuat ulang.
- [x] **Selaraskan konfigurasi dan dokumentasi.** Cocokkan [nilai bawaan API](../systems/platform/api/src/config/configuration.ts), [.env.example](../.env.example), [Compose](../compose.yml), dan [Compose pengembangan](../compose.dev.yml) dengan konfigurasi efektif. Koreksi komentar concurrency yang menyebut tiga saat nilai bawaan dua. Validasi bahwa waktu cadangan sintesis lebih kecil dari tenggat total. Jangan menyertakan alamat tunnel uji, token, atau kredensial lokal dalam konfigurasi rilis.
- [x] **Jaga jalur publikasi.** Pertahankan `queryStream()` dan `/query/stream` selama [worker knowledge](../systems/platform/api/src/workers/knowledge-worker.service.ts) masih menggunakannya untuk verifikasi generasi. Uji publikasi, pergantian generasi saat lease aktif, dan pembatalan publikasi di lingkungan uji. Pastikan permintaan warga tetap melalui B + D.

### 5. Bekukan kandidat rilis

- [x] Periksa diff dan daftar berkas baru. Kelompokkan perbaikan produksi, tes regresi, perubahan runner, dan bukti tersamarkan agar dapat ditinjau terpisah. Jauhkan hasil build, cadangan, dump, konfigurasi privat, dan isi mentah `.data/` dari commit. Jangan menghapus pekerjaan lain di workspace.
- [x] Bangun ulang API dan worker dari revisi yang sama. Catat commit atau checksum seluruh masukan build termasuk berkas baru, versi adapter, model, dataset, evaluator, dan konfigurasi efektif. Verifikasi proses yang menerima permintaan benar-benar memakai build baru. Bila kode atau konfigurasi berubah sesudahnya, ulangi pengujian kandidat yang terdampak dan seri final pada revisi terbaru.
- [x] Lakukan uji awal dari artefak produksi tanpa opsi benchmark. Uji satu pertanyaan sederhana, satu pertanyaan bertahap, dan satu sumber terlarang. Pastikan pemulihan dapat dilakukan dengan mengembalikan artefak rilis stabil dan konfigurasi yang cocok tanpa mengganti pointer indeks atau menambahkan pilihan mode.

## Verifikasi dan keputusan rilis

Jalankan berurutan. Bila uji terkendali gagal, periksa jejak dan perbaiki penyebabnya sebelum menghabiskan waktu untuk seri penuh. Gunakan direktori keluaran baru untuk setiap build. Simpan identitas build, checksum dataset, konfigurasi, dan versi evaluator.

| Pemeriksaan                 | Syarat lulus                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q07 terkendali              | 3/3 menjawab pembaruan dan lampiran dengan M2 dan D2. Tidak mencari platform untuk langkah yang tidak diminta.                                                                                                                                                                                                                                                                 |
| Q08 terkendali              | 3/3 menunjukkan M2 → D2 → P2 dalam jejak pencarian, menyebut Brankas Uji serta Unduh dengan sitasi P2, tanpa `call_budget` atau penghentian prematur.                                                                                                                                                                                                                          |
| Q05 dan FIVE                | Q05 3/3 mencakup D1, M1, P1 tanpa kehabisan kuota atau menciptakan prasyarat. FIVE 3/3 mencakup kelima sumber dalam satu putaran tanpa perencana.                                                                                                                                                                                                                              |
| Jalur sederhana dan negatif | Q01–Q03 satu putaran tanpa perencana. Q09 mengakui biaya belum diketahui. Q10–Q12 serta kontrol kosong tidak membocorkan sumber terlarang. Bedakan error teknis dari jawaban tanpa bukti.                                                                                                                                                                                      |
| Regresi kode                | Typecheck, lint, build, seluruh unit test Platform API, tes evaluator, dan integrasi akses serta lease lulus pada revisi yang sama. Catat tes yang dilewati secara eksplisit.                                                                                                                                                                                                  |
| Percakapan penuh            | [Runner](../scripts/knowledge-benchmark.mjs) menjalankan 12 pertanyaan × 3 pengulangan pada API yang dibangun ulang. [Evaluator](../scripts/knowledge-evaluate.mjs) menilai 36/36, tanpa error, pelanggaran isolasi, sitasi asing, atau beda antara streaming dan hasil tersimpan. Tinjau kasus yang ditandai. Bandingkan p50/p95 dan jumlah panggilan dengan seri sebelumnya. |

**Keputusan seri i adalah siap rilis.** Bukti dan risiko latensi tercantum di laporan final. Laporan akhir memisahkan hasil harness, percakapan penuh, dan evaluasi manusia. Jangan memakai keberhasilan unit test lama untuk menutup kekurangan hasil nyata.

## Pembersihan lingkungan verifikasi

Sesi `f` menggunakan `bplusd-db` (55434), `platform-test-db` (55433), `bplusd-seaweedfs` (8334), `bplusd-adapter` (9622), jaringan `bplusd-verify`, dan `/home/faishal/bplusd-verify` di `ai-server`. Lokal terdapat API 4100, worker, dan tunnel termasuk port 11434. Saat diperiksa, Docker melaporkan `bplusd-db` berstatus `unhealthy` meski `pg_isready` menerima koneksi. Periksa healthcheck dan kesiapan indeks sebelum seri berikutnya. Belum ada bukti yang menghubungkan status itu dengan habisnya kuota Q08.

- [x] Sebelum menguji ulang, pastikan sesi masih dimiliki tim pengujian, tidak ada proses lain yang menulis hasil, serta API dan harness memuat revisi yang sama. Kontrol kosong memerlukan lingkungan kosong terpisah atau pengukuran sebelum pemuatan ulang.
- [x] **Arsipkan hasil terlebih dahulu.** Simpan manifest, konfigurasi tersamarkan, checksum, hasil gagal dan lulus, serta keputusan rilis per seri. Pastikan evaluasi ulang dapat berjalan dari arsip tanpa server aktif. Simpan peta kepemilikan privat hingga pemeriksaan residu selesai.
- [x] **Inventarisasi ulang.** Ikuti [rencana pembersihan](rencana-pembersihan-pilot-knowledge.md) untuk sesi `f` dan sesi lanjutan. Catat PID, port, pengguna tunnel, ID container, mount, volume, jaringan, namespace indeks, dan pemilik masing-masing. Jalankan simulasi sebelum tindakan. Jangan memakai daftar target pilot lama untuk sesi baru.
- [x] **Tutup pekerjaan uji.** Hentikan pengiriman permintaan baru, tunggu pekerjaan dan lease aktif selesai, lalu bersihkan publikasi, izin baca uji, indeks, cache, dan objek sintetis yang telah dipastikan milik sesi. Pertahankan API admin, worker, adapter, serta database yang dibutuhkan hingga verifikasi data selesai.
- [x] **Lepas infrastruktur sementara.** Hentikan API lokal, worker, dan tunnel khusus sesi. Lepas hanya container, jaringan, volume, serta direktori uji yang sudah diverifikasi dan tidak dipakai sesi lain. Pertahankan AI Plane utama, model, dan layanan bersama. Hindari penghapusan global atau berdasarkan pola nama.
- [x] **Verifikasi penutupan.** Bandingkan kesehatan layanan utama dan hasil kueri kontrol sebelum dan sesudah pembersihan. Simpan simulasi akhir dengan target `activeTargets: 0` untuk setiap sesi yang ditutup. Jika investigasi masih memerlukan lingkungan aktif, catat target, alasan, pemilik, dan waktu pemeriksaan berikutnya. Tandai penutupan sebagai tertunda.

## Kriteria selesai dan serah terima

| Hasil              | Bukti yang harus tersedia                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kode produksi siap | Satu jalur B + D adaptif, perubahan sudah ditinjau, build final dapat direproduksi, tes regresi serta publikasi lulus, dan tidak ada konfigurasi atau data pilot yang masuk artefak produksi.                                                     |
| Keputusan rilis    | Ringkasan per build berisi hasil seluruh gerbang, perbandingan dengan seri sebelumnya, temuan tinjauan manusia, risiko tersisa, serta keputusan **siap rilis** atau **tahan rilis**. Kegagalan atau bukti yang belum lengkap tetap menahan rilis. |
| Lingkungan ditutup | Arsip dan checksum terverifikasi, simulasi akhir sesi terbaru tersimpan, tidak ada target uji tersisa, dan layanan utama sehat. Pembersihan tetap dijalankan setelah investigasi selesai meski keputusan rilis ditahan.                           |

Perbarui laporan bukti dan checklist berdasarkan hasil aktual. Cantumkan revisi final, lokasi bukti, perubahan perilaku, dan langkah pemulihan. Keputusan siap rilis tidak menjalankan deployment produksi secara otomatis.
