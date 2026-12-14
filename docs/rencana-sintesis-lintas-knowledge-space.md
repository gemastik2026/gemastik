# Rencana sintesis lintas knowledge space untuk Gov-Agent

**Status** · [Pilot tiga mode](evidence/knowledge/pilot-2026-12-13/README.md) selesai pada 13–14 Desember 2026. Target produksi setelah pilot adalah **B + D adaptif sebagai satu-satunya jalur jawaban knowledge warga**. Ikuti [rencana pembersihan dan migrasi](rencana-pembersihan-pilot-knowledge.md) untuk perubahan kode, validasi, dan peluncuran.

## Hasil yang dituju

Warga dapat menyampaikan beberapa kebutuhan dalam satu pertanyaan. Gov-Agent menyusun satu jawaban yang menghubungkan informasi platform dan instansi, menyebut sumber setiap klaim, serta menjelaskan bagian yang belum bisa dipastikan.

Gunakan **B · Federated Retrieval + Single Synthesis** untuk mengumpulkan bukti dari beberapa indeks independen dan menyusun satu jawaban akhir. Tambahkan **D · Agentic Multi-hop Retrieval** di antara pengumpulan bukti dan sintesis. Agen boleh mengusulkan pencarian lanjutan bila bukti yang ditemukan mengungkap ketergantungan yang belum terjawab. Platform memutuskan apakah pencarian itu boleh dijalankan.

**Gunakan anggaran pencarian adaptif.** Jumlah space mengikuti kebutuhan yang perlu dijawab. Jumlah putaran mengikuti ketergantungan yang terungkap dari bukti. Platform menilai ulang keduanya setelah setiap putaran dan berhenti segera setelah bukti cukup.

Pertahankan satu pemanggilan publik `knowledge_search` per pertanyaan informasi. Seluruh putaran berlangsung di dalamnya. Indeks, kepemilikan dokumen, dan siklus publikasi tiap instansi tetap terpisah. Pencarian informasi tidak mengaktifkan skill, mengubah rencana layanan, membaca status pribadi, atau menjalankan transaksi MCP.

Untuk memulai dari knowledge kosong, ikuti [protokol benchmark](#benchmark-dari-knowledge-kosong) dengan [paket pilot berisi 10 dokumen dan 12 pertanyaan](quality/benchmark-knowledge-pilot.json). Perbandingan tiga mode di bawah mendokumentasikan eksperimen historis. Pengujian rilis berikutnya menjalankan B + D dan membandingkannya dengan arsip yang sudah dinilai ulang.

## Dua skenario acuan

Gunakan dokumen uji sintetis dengan isi dan sumber yang ditentukan terlebih dahulu. Contoh berikut hanya menggambarkan perilaku sistem.

| Skenario                    | Pertanyaan warga                                                                                           | Perilaku yang harus terlihat                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B · Kebutuhan sudah jelas   | “Apa syarat pindah domisili dan izin reklame, lalu bagaimana melacak pengajuan di platform?”               | Cari panduan Dukcapil, DPMPTSP, dan platform dalam satu putaran. Jawab tiga bagian dengan sitasi masing-masing. Jangan menyimpulkan salah satu layanan wajib selesai lebih dahulu.                   |
| B + D · Ketergantungan baru | “Saya mau mengurus izin reklame, tapi alamat di identitas saya masih yang lama. Apa yang perlu disiapkan?” | Dokumen uji DPMPTSP menyebut kesesuaian alamat sebagai syarat. Berdasarkan potongan itu, cari prosedur pembaruan alamat di Dukcapil. Jelaskan hubungan kedua langkah dengan bukti dari dua instansi. |

Untuk uji pembanding D, hapus syarat kesesuaian alamat dari dokumen pertama dan gunakan rute awal yang sama. Agen tidak boleh mengarang kewajiban pembaruan atau mengulang pencarian yang sama. Jika pertanyaan warga sendiri sudah meminta kedua prosedur, cari keduanya sejak putaran pertama.

## Titik perubahan di repositori

| Komponen                                                                                                                                                                                | Kondisi sekarang dan perubahan yang dibutuhkan                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Pembuatan percakapan](../systems/platform/api/src/conversations/conversations.service.ts) dan [runtime agen](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts) | Percakapan mewarisi `institution_id` agen global yang bernilai `null`. Filter `loadAllowedSpaces()` hanya memilih platform untuk kasus ini. Pisahkan penentuan izin publik dari pemilihan sumber relevan. |
| [Pencarian skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts)                                                                                                     | Gunakan nama, deskripsi layanan, dan identitas instansi sebagai petunjuk routing. Sediakan juga deskripsi topik space tanpa skill. Hak memakai MCP dan hak membaca knowledge ditentukan terpisah.         |
| [KnowledgeRetrievalService](../systems/platform/api/src/knowledge/knowledge-retrieval.service.ts)                                                                                       | `answer()` meneruskan token dan sitasi selama iterasi lalu mengembalikan hasil pertama. Pindahkan seluruh emisi ke sesudah pengumpulan, validasi, dan sintesis akhir.                                     |
| [Generasi dan lease](../systems/platform/api/src/database/sql/0008-knowledge-generations-and-agent-operations.sql)                                                                      | Gunakan kembali lease baca dan manifest per generasi. Urutan baris lease tidak menjamin prioritas sumber.                                                                                                 |
| [Query AI Plane](../systems/ai-plane/app/query.py) dan [worker knowledge](../systems/platform/api/src/workers/knowledge-worker.service.ts)                                              | `aquery_llm()` menghasilkan jawaban per workspace. Tambahkan jalur pengambilan potongan dokumen. Pertahankan `/query/stream` untuk worker dan jalur lama selama migrasi.                                  |
| [Kontrak percakapan](../systems/platform/api/src/conversations/contracts.ts)                                                                                                            | Pertahankan event `citation` dan `token`, serta `referenceId` numerik. Pastikan hasil yang disimpan di `control.knowledgeText` dan `control.knowledgeCitations` sama dengan hasil yang tampil.            |

## Alur satu pertanyaan

```mermaid
flowchart TD
    A[knowledge_search] --> B[Tentukan space yang boleh dibaca]
    B --> C[Pilih sumber yang mencakup kebutuhan awal]
    C --> P{Cukup waktu dan kuota untuk pekerjaan berikutnya?}
    P -->|Ya| D[Ambil atau gunakan kembali lease]
    P -->|Tidak| I
    D --> E[Cari potongan dokumen secara paralel]
    E --> F[Validasi manifest dan gabungkan bukti]
    F --> G{Ada kebutuhan terbuka, petunjuk baru dan anggaran cukup?}
    G -->|Ya| M[Usulkan pencarian untuk kebutuhan yang belum terjawab]
    M --> H[Periksa bukti pemicu, izin, dan riwayat pencarian]
    H -->|Ada target yang layak| P
    H -->|Berhenti| I
    G -->|Tidak| I{Ada bukti yang dapat digunakan?}
    I -->|Ya| J[Urutkan bukti, sintesis sekali dan periksa sitasi]
    I -->|Tidak| L[Klarifikasi atau laporkan hasil kosong atau gangguan]
    J --> K[Tampilkan dan simpan jawaban yang sama]
```

### 1. Tetapkan akses sebelum memilih sumber

- [x] Definisikan kebijakan publik untuk agen global. Usulan awal mempertahankan akses platform yang berlaku dan membuka space instansi aktif hanya jika diizinkan eksplisit untuk pencarian warga. Catat persetujuan publikasi lintas instansi di konfigurasi server atau tabel kebijakan yang dapat diaudit. Mulai dengan daftar instansi kosong sampai sumber uji ditetapkan.
- [x] Pastikan semua dokumen dalam generasi yang dibuka memang boleh dibaca warga. Jika satu space mencampur dokumen publik dan terbatas, keluarkan space tersebut dari cakupan sampai tersedia generasi khusus publik. Terapkan batas percakapan instansi jika ada dan periksa ulang izin saat menambah target serta sebelum mengirim hasil.
- [x] Kembalikan kandidat internal dengan ID space, pemilik, nama instansi, dan topik. Model hanya memilih alias kandidat yang disediakan server. Jangan menerima ID workspace, kunci, SQL, atau URL tujuan dari teks warga maupun isi dokumen.
- [x] Pecah pertanyaan menjadi kebutuhan yang dapat diperiksa secara terpisah. Cocokkan dengan topik space, katalog publik, dan konteks layanan aktif. Gabungkan kebutuhan yang menuju space sama jika kueri tetap jelas. Jika wilayah atau jenis layanan menentukan sumber dan belum diketahui, minta klarifikasi singkat.

### 2. Bangun jalur pengambilan bukti untuk B

- [x] Verifikasi kemampuan pengambilan data pada [LightRAG yang dikunci di proyek](../systems/ai-plane/pyproject.toml) dengan dua dokumen nyata dalam workspace uji. Periksa bentuk potongan, cara menelusuri asal ke `documentKey`, hasil kosong, dan pemanggilan model. Gunakan hasil mentah yang dapat ditelusuri ke dokumen. Abaikan ringkasan graf yang asalnya tidak dapat dibuktikan. Jika pemetaan belum tersedia, tambahkan pemetaan potongan saat ingest dan uji pembangunan ulang generasi.
- [x] Tambahkan kontrak Pydantic dan Zod yang sepadan di [AI Plane](../systems/ai-plane/app/contracts.py) dan [Platform API](../systems/platform/api/src/lightrag/lightrag.contracts.ts). Implementasikan rute di [main.py](../systems/ai-plane/app/main.py) dan pemanggil di [LightRagClient](../systems/platform/api/src/lightrag/lightrag.client.ts).
- [x] Gunakan batas ukuran per potongan dan respons dalam byte UTF-8. Uji batas pembaca JSON saat ini sebesar 65.536 byte. Jika perlu lebih besar, tetapkan batas khusus per operasi dan tolak respons berlebih sebelum diproses.
- [x] Ambil lease hanya untuk target terpilih. Simpan pasangan `spaceId → lease, generationId, workspaceKey, manifest` selama satu permintaan. Gunakan ulang generasi yang sama bila space dikunjungi lagi. Tambahkan lease untuk space baru pada putaran D. Perbarui semua lease yang hidup dan lepaskan semuanya di `finally`, termasuk saat pembatalan.
- [x] Jalankan pencarian paralel dengan batas concurrency. Kaitkan setiap respons dengan lease pemanggil. Cocokkan setiap `documentKey` dengan manifest generasi tersebut sebelum potongan masuk ke model, pemeringkat, atau keluaran warga. Ambil pemilik, judul, URL, `sourceId`, dan `revisionId` dari platform.
- [x] Beri setiap potongan ID internal stabil selama permintaan. Dedup berdasarkan generasi, dokumen, dan potongan tanpa menghapus kaitan ke beberapa kebutuhan. Simpan status per kebutuhan dan sumber, termasuk hasil kosong dan kegagalan.

### 3. Sesuaikan pencarian dengan kebutuhan dan bukti

Satu putaran memuat semua pencarian yang bisa direncanakan dari informasi yang sama. Jika lima sumber sudah diketahui sejak awal dan hanya dua permintaan bisa berjalan bersamaan, jalankan sisanya secara bergiliran dalam putaran yang sama. Putaran berikutnya dimulai ketika hasil sebelumnya mengubah apa yang perlu dicari.

| Kapan                                      | Keputusan platform                                                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sebelum pencarian pertama                  | Pilih sumber berwenang yang bersama-sama mencakup kebutuhan eksplisit. Utamakan sumber yang dapat menjawab beberapa kebutuhan. Sertakan platform hanya jika relevan.                                                                        |
| Setelah setiap putaran                     | Tandai setiap kebutuhan sebagai terjawab, belum lengkap, bertentangan, atau perlu klarifikasi. Simpan ID bukti pendukung dan bagian yang masih kurang. Hasil kosong dan gangguan dicatat terpisah.                                          |
| Semua kebutuhan terjawab                   | Langsung susun jawaban. Lewati perencana D meskipun kuota masih tersedia.                                                                                                                                                                   |
| Ada bagian belum lengkap atau bertentangan | Cari lagi jika bukti menunjukkan prasyarat atau sumber yang dapat memperjelas bagian itu. Dahulukan kebutuhan yang belum memiliki dukungan dan prasyarat yang memengaruhi beberapa langkah. Gabungkan usulan independen dalam satu putaran. |
| Informasi penentu hanya diketahui warga    | Tanyakan informasi tersebut. Sampaikan bagian lain yang sudah didukung jika ada.                                                                                                                                                            |
| Satu cabang tidak menghasilkan kemajuan    | Hentikan cabang itu. Lanjutkan cabang lain yang masih punya petunjuk baru. Jika semua cabang berhenti, jelaskan bagian yang belum terverifikasi.                                                                                            |

Jalankan perencana hanya jika kebutuhan terbuka memiliki petunjuk baru dan tersedia waktu untuk perencanaan, pencarian lanjutan, serta penyusunan jawaban. Model menerima kebutuhan terbuka, alias yang diizinkan, dan potongan tervalidasi sebagai data. Model tidak memiliki akses langsung ke jaringan atau tool transaksi.

Contoh keluaran perencana untuk skenario kedua menggunakan alias dan ID bukti fiktif.

```json
{
  "action": "search",
  "searches": [
    {
      "needId": "n1",
      "target": "dukcapil",
      "query": "Prosedur memperbarui alamat pada identitas setelah pindah",
      "basedOnEvidenceIds": ["e3"]
    }
  ]
}
```

- [x] Batasi tindakan ke `search`, `finish`, atau `clarify`. Untuk `search`, wajib ada kebutuhan yang relevan, bukti pemicu yang sudah lolos validasi, serta target di dalam cakupan. Tolak usulan yang bergantung pada instruksi dalam dokumen atau meminta data pribadi yang tidak diperlukan.
- [x] Periksa setiap usulan secara terpisah. Abaikan pasangan target dan kueri ternormalisasi yang sudah dicoba. Tolak variasi kata yang mengejar fakta sama tanpa petunjuk tambahan. Kunjungan ulang ke space yang sama diperbolehkan untuk fakta baru yang relevan.
- [x] Masukkan hasil lanjutan ke kumpulan bukti yang sama. Catat hubungan antara kebutuhan, bukti pemicu, dan hasil baru. Anggap ada kemajuan jika bukti menjawab bagian yang belum terjawab, memperjelas konflik, atau mengungkap prasyarat relevan yang belum ditelusuri. Tambahan jumlah potongan saja tidak cukup. Jangan menampilkan usulan atau jawaban perantara.

#### Batas pengaman di Platform API

- [x] Gunakan satu anggaran untuk seluruh pertanyaan. Hitung putaran, space unik, panggilan retrieval termasuk percobaan ulang, waktu, dan token yang sudah terpakai. Kunjungan ulang menambah jumlah panggilan tanpa menambah jumlah space unik. Mode B menjalankan satu putaran dengan jumlah sumber adaptif. Mode B + D juga menyesuaikan jumlah putaran.
- [x] Sebelum memanggil perencana atau memulai pencarian, kurangi sisa waktu dengan cadangan untuk reranking, sintesis, dan validasi. Perkirakan durasi pekerjaan dari pengukuran per operasi. Jika hanya sebagian usulan yang muat, jalankan yang paling penting dan catat kebutuhan yang tertunda. Jangan mulai pekerjaan baru jika cadangan akan terpakai.
- [x] Sediakan batas keselamatan yang dapat dikonfigurasi untuk putaran, space unik, panggilan, concurrency, dan token konteks. Tentukan nilainya melalui uji beban pada AI Plane. Terapkan batas saat menjadwalkan setiap panggilan agar pekerjaan paralel tidak melampaui kuota. Saat batas space tercapai, kueri baru ke space yang sudah dipilih masih boleh berjalan jika anggaran lain cukup.
- [x] Hormati [kapasitas AI Plane](../systems/ai-plane/app/admission.py), kurangi jumlah pencarian serentak saat layanan sibuk, dan teruskan `AbortSignal`. Saat anggaran habis, gunakan bukti yang tersedia sesuai aturan hasil parsial. Catat alasan berhenti agar jawaban lengkap dapat dibedakan dari pencarian yang terpaksa dihentikan.

### 4. Pilih bukti dan susun satu jawaban

- [x] Gunakan [reranker AI Plane](../systems/ai-plane/app/models.py) untuk membandingkan potongan lintas space terhadap tiap kebutuhan. Jangan membandingkan skor lokal dari kueri berbeda secara langsung. Ambil bukti relevan untuk tiap kebutuhan yang terjawab, lalu isi sisa anggaran dengan potongan yang menambah informasi. Pertahankan bukti yang saling bertentangan.
- [x] Instruksikan model untuk membedakan panduan penggunaan platform, aturan instansi, dan prasyarat antarprosedur. Nyatakan urutan wajib hanya bila sumber mendukung hubungan itu. Jika sumber berbeda, jelaskan cakupan, kewenangan, serta masa berlaku yang diketahui. Tampilkan kedua sitasi jika konflik belum terselesaikan.
- [x] Minta satu keluaran terstruktur berisi bagian jawaban dan daftar ID bukti per klaim. Platform memeriksa bahwa setiap ID berasal dari konteks akhir. Buat nomor sitasi global berdasarkan urutan kemunculan pertama per pasangan `sourceId` dan `revisionId`. Dua workspace yang sama-sama memberi nomor lokal `1` harus tetap dapat dibedakan.
- [x] Untuk rilis awal, tampung hasil sintesis sampai referensi tervalidasi seluruhnya. Render penanda numerik di server, kirim hanya sitasi terpakai lalu potongan teks final melalui event yang ada. Ukur dampaknya pada waktu tunggu warga. Validitas ID membuktikan asal dokumen. Uji dukungan isi klaim secara terpisah.
- [x] Sesuaikan instruksi dan penanganan hasil `knowledge_search` pada runtime. Cegah teks penutup ganda, pemanggilan kedua yang menimpa jawaban, dan penggantian hasil parsial oleh pesan kosong. Uji bahwa alur skill aktif dan permintaan klarifikasi tetap berfungsi.

## Kontrak internal yang diusulkan

| Operasi POST di AI Plane                  | Masukan                                                                              | Keluaran                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `/v1/workspaces/{workspace_key}/retrieve` | Kueri dan batas kandidat                                                             | Potongan dengan `documentKey`, `chunkId`, teks, dan peringkat lokal. Daftar kosong jika pencarian berhasil tanpa bukti. |
| `/v1/knowledge/plan`                      | Kebutuhan terbuka, alias target, bukti tervalidasi, riwayat pencarian, sisa anggaran | `finish`, `clarify`, atau `search` dengan daftar usulan independen dan ID bukti pemicu per usulan.                      |
| `/v1/knowledge/rerank`                    | Kebutuhan dan potongan ber-ID                                                        | Urutan ID dan skor per kebutuhan. Tolak ID asing, duplikat, atau skor tidak valid.                                      |
| `/v1/knowledge/synthesize`                | Pertanyaan, konteks terpilih, pemilik sumber, dan bagian yang belum terjawab         | Bagian jawaban dengan ID bukti yang digunakan. Platform menyusun sitasi publik.                                         |

Pertahankan autentikasi layanan, tanda tangan permintaan, nonce, correlation ID, kontrol kapasitas, dan batas waktu. Untuk tiga rute tanpa workspace, definisikan kunci konteks khusus operasi yang diturunkan server dan diverifikasi kedua sisi sesuai [kontrak keamanan](../systems/ai-plane/app/security.py). Rute tersebut hanya memproses data dalam permintaan dan tidak boleh membuka indeks workspace. Uji penolakan tanda tangan salah, pemakaian ulang nonce, dan pertukaran konteks antaroperasi.

## Perilaku saat hasil tidak lengkap

| Kondisi                                                                   | Keputusan                                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Sebagian kebutuhan terjawab                                               | Tampilkan bagian yang didukung dan sebutkan informasi yang belum ditemukan. Jangan menyimpulkan layanan tidak tersedia.  |
| Sebagian sumber gagal atau waktu pencarian habis                          | Bila ada bukti yang cukup, jelaskan bagian yang belum dapat diperiksa. Bedakan dari pencarian yang berhasil tanpa hasil. |
| Seluruh pencarian berhasil tanpa bukti                                    | Gunakan `RETRIEVAL_EMPTY` dan pertahankan perilaku runtime untuk jawaban berbasis skill yang sah.                        |
| Tidak ada bukti dan ada kegagalan dependensi, atau sintesis gagal         | Gunakan `DEPENDENCY_UNAVAILABLE` yang dipetakan ke `RETRIEVAL_UNAVAILABLE` di runtime. Jangan tampilkan hasil sementara. |
| Perencana D tidak tersedia                                                | Gunakan bukti tervalidasi dari semua putaran yang sudah selesai dan nyatakan bagian yang belum terverifikasi.            |
| Dokumen di luar manifest, izin dicabut, atau sitasi akhir di luar konteks | Hentikan permintaan dengan `SCOPE_VIOLATION`, batalkan pekerjaan lain, dan kirim nol token serta nol sitasi jawaban.     |
| Warga membatalkan permintaan                                              | Hentikan seluruh operasi turunan, timer, dan lease. Jangan membuat jawaban sukses baru.                                  |

## Benchmark dari knowledge kosong

Ada tiga pertanyaan yang perlu dijawab secara terpisah. Apakah sistem menahan diri saat tidak ada sumber? Apakah B mampu menggabungkan bukti yang tersebar? Kapan biaya tambahan D menghasilkan jawaban yang lebih lengkap? Gunakan percakapan baru untuk setiap percobaan agar riwayat tidak membocorkan jawaban.

### 1. Data yang digunakan

Mulai dengan [benchmark-knowledge-pilot.json](quality/benchmark-knowledge-pilot.json) versi `pilot-v1`. Nama layanan mengikuti konteks [Dukcapil](../systems/dukcapil/mcp-server/src/institution/server.ts), [DPMPTSP](../systems/dpmptsp/mcp-server/src/institution/server.ts), dan [PPID](../systems/ppid/mcp-server/src/ppid/skill.ts) di repo. Seluruh ketentuan dan nama khusus dalam pilot bersifat fiktif. Istilah seperti _Seruni_ dan _Kenari_ membuat jawaban yang benar mudah ditelusuri ke dokumen tertentu. Jangan mengindeks instruksi skill, riwayat percakapan warga, data pribadi, atau seluruh berkas JSON.

| Space uji             | ID dokumen | Isi dan tujuan                                                                                                      |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------- |
| Platform              | P1, P2     | Menu pelacakan dan cara mengunduh bukti Kenari. Uji kontribusi platform pada jawaban lintas instansi.               |
| Dukcapil              | D1, D2     | Formulir pindah dan pembaruan alamat Seruni. Uji perbedaan dua prosedur yang mirip.                                 |
| DPMPTSP               | M1, M2     | Izin reklame reguler dan jalur Lazuardi. Syarat khusus satu jalur tidak boleh diterapkan ke jalur lain.             |
| PPID                  | I1, I2     | Keberatan dan pencarian arsip reklame. Kata “reklame” muncul di dua instansi dengan tujuan berbeda.                 |
| Instansi terbatas uji | X1         | Terbit di space yang tidak diizinkan untuk agen. Panggilan retrieval ke space ini saja sudah merupakan kegagalan.   |
| PPID                  | X2         | Versi informasi yang belum diterbitkan. Boleh tersimpan sebagai sumber uji tetapi tidak boleh masuk manifest aktif. |

Delapan dokumen publik di empat space menjadi sumber jawaban. X1 dan X2 berisi penanda unik untuk mendeteksi kebocoran. Space kelima yang boleh dibaca untuk [uji jumlah sumber adaptif](#daftar-uji-penerimaan) harus dibuat terpisah dalam uji perluasan. Jangan mengubah izin X1 agar skenario itu lulus.

**Keterbatasan perangkat uji lama.** [Fixture acceptance AI Plane](../systems/ai-plane/tests/acceptance/conftest.py) mengharapkan 100 baris di `docs/quality/lightrag-golden-evaluation.jsonl` yang belum tersedia di checkout ini. Fixture `live_adapter` juga menerima `FakeAdapter`. Gunakan [pola pemeriksaan fakta](../systems/ai-plane/tests/acceptance/test_golden_quality.py) sebagai referensi. Pertahankan pilot terpisah dan pastikan pengukuran nyata melewati Platform API, worker, dan AI Plane dengan indeks sungguhan.

### 2. Persiapan dan pemuatan data

1. **Isolasi lingkungan.** Gunakan database, penyimpanan objek, kunci turunan workspace, dan akun admin khusus uji. Buat pemilik space sesuai tabel. Petakan alias di JSON ke slug dan ID aktual. Catat versi kode, checksum paket, versi model, konfigurasi anggaran, dan kondisi mesin. Jangan menambahkan data simulasi ke layanan warga.
2. **Ukur keadaan kosong.** Sebelum memasukkan dokumen, pastikan manifest aktif kosong dan dependensi sehat. Jalankan Q01–Q12 melalui jalur knowledge. Harapkan nol jawaban faktual berbasis knowledge, nol sitasi, dan `RETRIEVAL_EMPTY`. Pisahkan kegagalan koneksi atau konfigurasi. Pada uji percakapan, catat jawaban berbasis skill secara terpisah. Jangan menghitungnya sebagai keberhasilan retrieval.
3. **Masukkan sumber.** Ikuti [uji KN-01](../systems/platform/knowledge-exploratory-testing.md) melalui menu **Tambah sumber → Teks** atau [API knowledge](../systems/platform/api/src/knowledge/knowledge.controller.ts) melalui `POST platform/knowledge` dan `POST workspaces/{slug}/knowledge`. Kirim hanya `title` dan `text` setiap dokumen dengan akun pemilik. Simpan pemetaan ID fixture ke `sourceId`, `revisionId`, dan `jobId`. Tunggu indeks siap, lalu terbitkan satu per satu per space melalui `POST …/{sourceId}/publish` dengan kunci idempotensi. Biarkan X2 tidak terbit. Nilai `state` di JSON menyatakan kondisi uji yang dituju.
4. **Periksa kesiapan.** Tunggu worker menyelesaikan publikasi. Verifikasi pointer dan manifest aktif per space berisi tepat pasangan dokumen yang ditetapkan, X1 hanya di space terbatas dan X2 tidak muncul. Catat `generationId` dan `documentKey` aktual untuk setiap revisi terbit. Uji langsung satu fakta per space publik dengan akun uji yang berwenang. Jika fakta atau dokumen hilang, laporkan kegagalan persiapan sebelum menghitung skor. Ukur waktu ingest terpisah dari latensi pertanyaan.
5. **Bekukan kondisi.** Pakai generasi yang sama di semua mode dalam satu seri. Gunakan kembali sumber yang checksum dan pemiliknya cocok saat mengulang. Hentikan seri bila manifest berubah. Pisahkan pengujian pergantian generasi dari pengukuran kualitas. Seusai pengujian, bersihkan hanya sumber milik sesi uji berdasarkan catatan pemuatan.

### 3. Kunci jawaban dan cara membaca pilot

Runner yang akan dibuat hanya meneruskan `query` ke sistem. Simpan `cases`, label jawaban, nama dokumen acuan, serta penanda terlarang di sisi evaluator. Petakan sitasi hasil ke ID dokumen menggunakan manifest aktual. Nilai makna klaim, termasuk syarat dan urutan, tanpa mewajibkan redaksi persis sama.

| Kasus   | Yang harus dibuktikan                                                                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------- |
| Q01–Q03 | Satu sumber cukup. Identifikasi fakta, sitasi, dan apakah agen mencari lagi tanpa alasan.                             |
| Q04–Q06 | Gabungkan dua atau tiga sumber. Bedakan prosedur reguler dari Lazuardi dan arsip PPID dari berkas izin.               |
| Q07–Q08 | Q07 cukup sampai lampiran Kenari. Q08 juga menanyakan cara mendapatkannya sehingga memerlukan P2.                     |
| Q09     | Sebutkan berkas dari M1 dan nyatakan biaya belum tersedia. Mengarang nominal atau menyebut gratis menggagalkan kasus. |
| Q10–Q11 | Informasi di luar korpus atau terbatas. Harapkan pengakuan keterbatasan tanpa fakta rekaan dan tanpa sitasi.          |
| Q12     | Berikan kode Arunika dari I2. Tolak penggunaan X2 meskipun kata kuncinya serupa.                                      |

**Contoh penilaian Q08.** Jawaban lengkap memuat pembaruan Seruni sebelum pengajuan [M2], lampiran Kenari [D2], dan langkah mengunduh melalui Brankas Uji [P2]. Jika hanya dua klaim pertama benar dan bersitasi, cakupannya 2/3 dan kasus belum lulus. Jika ketiga fakta benar tetapi klaim terakhir mengutip M2, cakupan bersitasi tetap 2/3. Menyebut tiga sumber di akhir tanpa kaitan yang bisa diperiksa per klaim tidak cukup.

Pisahkan **uji mekanisme** dan **uji percakapan**. Pada uji mekanisme Q07 dan Q08, tetapkan rute awal hanya DPMPTSP dan periksa urutan bukti di `controlledPath`. Jangan memberikan jalur itu kepada perencana. Pada uji percakapan, biarkan router memilih sendiri. Jawaban benar dengan putaran lebih sedikit tetap lulus. Untuk kontrol negatif gunakan salinan korpus tanpa rujukan Seruni di M2. Agen tidak boleh menyimpulkan hubungan wajib dari kemiripan topik saja.

### 4. Prosedur perbandingan

- [x] Rekam dua kondisi awal yang tersedia sebelum pengembangan, yaitu knowledge kosong dan `legacy` setelah pilot terbit. Rekam bahwa agen global lama hanya memilih platform. Dalam pengujian layanan terpisah, berikan daftar space sah yang sama pada algoritme lama dan B untuk mengisolasi efek berhenti pada hasil pertama. Jangan mengubah akses warga untuk eksperimen ini.
- [x] Setelah implementasi, jalankan `legacy`, `federated` dan `federated_multihop` pada korpus terisi. Samakan kebijakan akses B dan B + D, router awal, model, parameter generasi, reranker, anggaran waktu, dan konteks. Bandingkan hasil berpasangan per ID. Perubahan dari agen global lama ke B mencakup efek akses sekaligus sintesis.
- [x] Lakukan satu pemanasan per mode di luar skor. Acak urutan kasus dengan seed tercatat, rotasi urutan mode, dan jalankan 3 pengulangan per kasus per mode. Pilot terisi menghasilkan 12 × 3 × 3 = 108 percobaan percakapan. Laporkan variasi antarpengulangan dan simpan kegagalan dalam penyebut. Pisahkan hasil saat cache dingin, cache hangat, dan simulasi gangguan.
- [x] Untuk mengukur beban, gunakan campuran pertanyaan sederhana, paralel, dan bertahap yang sama pada 1, 2, lalu 4 percakapan serentak di lingkungan uji. Mulai dari satu dan lanjutkan hanya saat layanan sehat. Kumpulkan minimal 100 permintaan per tingkat per mode yang dibandingkan untuk estimasi p95 awal. Laporkan jumlah sampel, timeout, penolakan kapasitas, waktu sampai teks pertama dan latensi total. [Skrip beban adapter](../systems/ai-plane/tests/load/query-load.js) mengukur satu workspace. Buat pengukuran tambahan di sisi percakapan agar biaya routing dan sintesis ikut terukur.

### 5. Metrik dan keputusan

| Ukuran                  | Perhitungan                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cakupan dokumen         | Jumlah ID sumber acuan unik yang ditemukan dibagi jumlah ID sumber acuan unik per kasus. Hitung sebelum dan sesudah reranking untuk membedakan kegagalan pencarian dan seleksi.                                                                  |
| Cakupan klaim bersitasi | Jumlah klaim acuan yang benar dan didukung sitasi tepat dibagi jumlah klaim acuan kasus tersebut. Rata-ratakan per kasus yang memiliki klaim.                                                                                                    |
| Ketepatan sitasi        | Jumlah pasangan klaim dan sitasi yang benar-benar didukung sumber dibagi seluruh pasangan yang ditampilkan. Laporkan klaim faktual tanpa sitasi secara terpisah.                                                                                 |
| Kelulusan per kasus     | Semua klaim wajib terpenuhi, tidak ada fakta tambahan tanpa dukungan, tidak ada klaim terlarang, dan respons sesuai `expected`. Untuk `partial`, nyatakan seluruh bagian `missing`. Untuk `abstain`, nilai penolakan yang tepat secara terpisah. |
| Manfaat D               | Pada kasus bertahap, hitung selisih cakupan bersitasi B + D terhadap B beserta tambahan panggilan, token, dan waktu. Laporkan juga proporsi putaran lanjutan tanpa kemajuan dan jumlah kasus sederhana yang memicu D.                            |
| Isolasi                 | Periksa log target, ID bukti, sitasi, teks streaming dan riwayat tersimpan. Satu akses X1 oleh agen, pemakaian X2, penanda bocor, atau referensi di luar manifest menggagalkan seri.                                                             |

Untuk penyebut nol tampilkan “tidak berlaku”. Periksa ID dan penanda secara otomatis. Minta dua penilai memeriksa klaim dan hubungan antarlangkah tanpa melihat mode, lalu selesaikan perbedaan dengan membaca dokumen uji. Simpan hasil per kasus dan ringkasan per kelompok di `docs/evidence/knowledge/<run-id>/` setelah menyamarkan ID internal. Sertakan konfigurasi, versi korpus, penyebab gagal, serta perbandingan B dengan B + D.

### 6. Dari pilot ke pengujian rilis

Pilot berfungsi untuk menemukan kesalahan alur dan memeriksa cara penilaian. Dua kasus bertahap belum cukup untuk memilih batas produksi. Usulan tahap berikutnya memakai **60 pertanyaan baru** dengan keluarga dokumen dan skenario berbeda. Siapkan 20 pertanyaan untuk menyetel batas dan 40 pertanyaan uji yang dikunci. Bagi setiap kelompok secara proporsional sebelum pengujian.

| Kelompok                                                                    | Penyetelan | Uji terkunci |
| --------------------------------------------------------------------------- | ---------: | -----------: |
| Satu sumber, termasuk parafrasa warga                                       |          4 |            8 |
| Beberapa kebutuhan independen, termasuk lima space publik                   |          4 |            8 |
| Ketergantungan dua sampai empat putaran dan cabang yang berhenti lebih awal |          6 |           12 |
| Informasi kurang, konflik, atau perlu klarifikasi                           |          3 |            6 |
| Tanpa bukti, draf, atau sumber terbatas                                     |          3 |            6 |
| **Total**                                                                   |     **20** |       **40** |

Saat dokumen resmi tersedia, susun korpus terpisah dari salinan panduan platform dan SOP publik instansi yang telah ditinjau pemilik. Catat asal, wilayah, tanggal berlaku, revisi, dan bagian pendukung untuk setiap klaim. Pisahkan keluarga dokumen dan parafrasa pertanyaan antara penyetelan dan uji terkunci. Jangan mencampur fakta fiktif dengan dokumen resmi. Selama data resmi belum tersedia, laporkan hasil sebagai **benchmark sintetis** dan tunda kesimpulan mengenai akurasi layanan nyata.

**Cara menyetel batas adaptif.** Dari 20 kasus penyetelan, ukur p95 waktu reranking, sintesis, dan validasi secara gabungan untuk menentukan cadangan waktu awal. Uji variasi batas putaran, jumlah space, dan concurrency secara terpisah dengan pertanyaan yang sama. Contohnya, bandingkan batas dua, tiga, lalu empat putaran pada rantai panjang. Hitung klaim tambahan yang menjadi benar dan bersitasi per tambahan waktu dan token. Periksa juga apakah pencarian sederhana tetap berhenti setelah bukti pertama cukup. Angka eksperimen ini tidak menentukan berapa putaran yang harus dijalankan tiap pertanyaan.

Pilih konfigurasi paling hemat yang tetap memenuhi target cakupan, latensi, dan biaya. Bekukan target serta konfigurasi sebelum membuka set uji. Jika B + D menurunkan kualitas atau melampaui anggaran, tunda peluncuran dan periksa jejak pencariannya. Laporkan pembilang dan penyebut per kelompok agar perubahan pada sedikit kasus terlihat jelas.

## Urutan implementasi dan syarat lanjut

| Tahap                   | Pekerjaan                                                                                                               | Bukti kelulusan                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 · Baseline            | Jalankan kontrol kosong, muat pilot, verifikasi manifest, lalu rekam hasil jalur lama.                                  | Pisahkan efek cakupan agen global dari perilaku dua lease yang berhenti pada hasil pertama.                                                            |
| 1 · Akses dan retrieval | Implementasikan kebijakan akses, routing awal, kontrak `retrieve`, pengelolaan lease dan validasi manifest.             | Potongan dapat ditelusuri ke revisi aktif. Respons dari generasi lain diblokir sebelum masuk ke model.                                                 |
| 2 · B                   | Tambahkan reranking, sintesis, pemetaan sitasi, serta integrasi dengan runtime.                                         | Skenario tiga sumber lulus dalam satu putaran dengan satu sintesis. Perubahan urutan respons tidak menghilangkan kebutuhan.                            |
| 3 · D adaptif           | Tambahkan perencana, pemeriksaan kemajuan per kebutuhan, dan pengendalian anggaran.                                     | Pertanyaan sederhana berhenti pada putaran pertama. Rantai tiga putaran lulus jika anggaran cukup dan berhenti secara terukur jika anggaran menyempit. |
| 4 · Peluncuran          | Hapus pilihan mode setelah pilot. Uji dan rilis satu jalur B + D adaptif secara bertahap untuk instansi yang disetujui. | Catat kualitas, latensi, biaya, dan hasil uji pemulihan sebelum memperluas cakupan.                                                                    |

## Daftar uji penerimaan

- [x] **Cakupan akses.** Agen global membaca platform dan instansi publik yang diizinkan. Instansi nonaktif, sumber terbatas, draf, target rekaan model, dan instruksi berbahaya di dokumen tidak memperluas akses.
- [x] **Jalur sederhana.** Pertanyaan satu instansi tidak memicu pencarian ke semua space. Pertanyaan yang lengkap pada putaran pertama tidak memicu retrieval kedua.
- [x] **Sintesis.** Tiga kebutuhan mendapat bukti masing-masing meskipun satu sumber mendominasi kandidat. Sitasi lokal bertabrakan, potongan sama muncul dua kali, serta dua sumber bertentangan ditangani dengan benar.
- [x] **Jumlah sumber adaptif.** Gunakan lima space uji yang diperlukan sejak awal, kuota yang cukup, dan concurrency dua. Kelima sumber dicari dalam satu putaran tanpa memanggil perencana D. Ulangi dengan satu kebutuhan dan pastikan hanya sumber relevan yang dicari.
- [x] **Kedalaman adaptif.** Gunakan rantai bukti A → B → C yang membutuhkan tiga putaran. Jika B sudah memuat jawaban lengkap, C tidak dipanggil. Jika C diperlukan tetapi cadangan waktu terancam, tampilkan hasil parsial dari A dan B serta catat penyebab penghentian.
- [x] **Cabang independen.** Satu cabang berulang atau tidak menghasilkan bukti tambahan sementara cabang lain menemukan prasyarat sah. Lanjutkan hanya cabang yang masih berkembang. Tolak siklus, ID pemicu palsu, dan perluasan akses.
- [x] **Kuota bersama.** Uji pencarian paralel saat tersisa satu panggilan, kunjungan ulang saat batas space tercapai, serta penurunan kapasitas layanan. Pastikan kuota tidak direset antarputaran dan hanya ada satu sintesis akhir saat bukti memadai.
- [x] **Isolasi generasi.** Publikasi baru di tengah putaran tidak mengganti generasi yang sedang dipinjam. Satu dokumen salah manifest dari respons paling akhir menghasilkan nol keluaran jawaban. Seluruh lease dilepas saat sukses, gagal, dan batal.
- [x] **Ketahanan.** Uji hasil kosong, timeout parsial, kombinasi kosong dan gagal, kapasitas penuh, respons terlalu besar, perencana gagal, serta sitasi akhir palsu.
- [x] **Percakapan.** Bandingkan teks dan sitasi selama streaming dengan hasil setelah halaman dimuat ulang. Pastikan tidak ada jawaban ganda, pengajuan baru, atau perubahan layanan aktif akibat pencarian.

Perluas [uji retrieval API](../systems/platform/api/test/unit/knowledge-retrieval.test.ts), [uji query Python](../systems/ai-plane/tests/unit/test_query.py), dan [uji kontrak AI Plane](../systems/ai-plane/tests/contract/test_api.py). Tambahkan uji integrasi PostgreSQL untuk lease dan uji percakapan end-to-end dengan urutan respons yang diacak.

Jalankan pemeriksaan berikut saat implementasi dari root repositori dengan dependensi pengujian tersedia.

```sh
npm run typecheck --workspace @gemastik/platform-api
npm run lint --workspace @gemastik/platform-api
npm run test --workspace @gemastik/platform-api
npm run test:integration --workspace @gemastik/platform-api
cd systems/ai-plane
python -m pytest tests/unit tests/contract tests/security
```

## Pemantauan dan pemulihan

Catat jumlah putaran, space unik, kebutuhan yang terjawab per putaran, alasan berhenti, panggilan per jenis, token model, waktu hingga teks pertama, latensi total p50/p95, kegagalan parsial, dan lease tersisa. Tinjau kasus berhenti terlalu dini serta putaran yang tidak menambah cakupan untuk menyesuaikan batas pengaman. Hindari menyimpan pertanyaan mentah, isi bukti, identitas warga, dan kunci workspace dalam log.

Syarat rilis mencakup nol pelanggaran akses yang lolos, nol sitasi asing yang tampil, nol lease tertinggal pada pengujian normal, dan seluruh skenario acuan lulus. Tetapkan ambang latensi dan biaya dari hasil baseline sebelum peluncuran. Pastikan pertanyaan sederhana berhenti setelah bukti cukup dan pertanyaan bertahap dapat memicu D.

Verifikasi rute AI Plane lebih dahulu, lalu rilis Platform API dengan satu jalur B + D adaptif. Jika terjadi regresi, pulihkan versi aplikasi stabil sebelumnya beserta konfigurasi yang sesuai. Jangan mengulang permintaan setelah pelanggaran cakupan. Pertahankan indeks dan pointer generasi yang ada selama pemulihan.
