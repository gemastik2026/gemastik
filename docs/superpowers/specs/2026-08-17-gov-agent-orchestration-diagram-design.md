# Desain Diagram Orkestrasi Gov-Agent (Gambar 4)

## Tujuan

Mengganti gambar pada caption “Gambar 4. Orkestrasi interaksi informasi, pelacakan status, dan pengajuan layanan pada Gov-Agent.” di `Proposal_GEMASTIK_XIX_Gov-Agent.docx` dengan diagram PlantUML yang lebih jelas menjelaskan mekanisme orkestrasi Gov-Agent.

## Ruang Lingkup

- Diagram tidak menyebut nama instansi tertentu.
- Semua label menggunakan bahasa Indonesia.
- Caption dan posisi gambar di dalam dokumen dipertahankan.
- Sumber PlantUML dan hasil render PNG disimpan di repositori agar diagram dapat diperbarui kembali.
- Hanya media yang terhubung ke Gambar 4 yang diganti; perubahan lain pada DOCX tidak boleh terpengaruh.

## Struktur Diagram

Diagram menggunakan activity diagram vertikal agar tetap terbaca pada ruang gambar sekitar 5,45 × 4,56 inci.

Alurnya adalah:

1. Warga menyampaikan kebutuhan.
2. Gov-Agent memahami maksud dan konteks permintaan.
3. Orkestrator memilih Service Skill yang sesuai.
4. Service Skill menentukan sumber resmi dan tool institusi yang boleh digunakan.
5. Proses diarahkan ke salah satu dari tiga jalur:
   - **Informasi resmi:** menelusuri Knowledge Base dan menyusun jawaban berbasis bukti resmi.
   - **Pelacakan status:** menjalankan Service Skill pelacakan, memvalidasi data pencarian, memanggil tool hanya-baca, lalu mengembalikan status institusional.
   - **Pengajuan layanan:** menjalankan Service Skill layanan, mengumpulkan dan memvalidasi data, memberi kesempatan tinjau/perbaiki, meminta konfirmasi akhir, lalu mengeksekusi tool MCP yang diizinkan.
6. Hasil dikembalikan kepada warga dan tindakan dicatat untuk audit.
7. Permintaan di luar cakupan, bukti tidak memadai, atau hasil yang tidak pasti dieskalasikan kepada petugas.

Service Skill menjadi pengendali setiap jalur. Tool tidak dipilih atau dipanggil secara bebas di luar aturan Service Skill.

## Presentasi Visual

- Orientasi atas-ke-bawah dengan percabangan yang jelas.
- Warna netral dengan aksen biru ringan agar sesuai dengan dokumen akademik dan tetap terbaca saat dicetak.
- Label dibuat ringkas dan dapat dipindai tanpa menghilangkan kontrol penting.
- Diagram tidak memuat judul internal karena caption dokumen sudah menjelaskan fungsinya.

## Artefak

- `docs/diagrams/gambar-4-orkestrasi-gov-agent.puml`
- `docs/diagrams/gambar-4-orkestrasi-gov-agent.png`
- `Proposal_GEMASTIK_XIX_Gov-Agent.docx` dengan media Gambar 4 yang telah diganti

## Verifikasi

- Kroki mengembalikan HTTP 200 dan hasil teridentifikasi sebagai PNG yang valid.
- Pemeriksaan visual memastikan tidak ada label terpotong, elemen bertumpuk, kontras rendah, atau alur sulit diikuti.
- Paket DOCX tetap valid dan dapat dibuka oleh LibreOffice.
- Caption Gambar 4 tetap ada dan gambar baru berada tepat sebelum caption tersebut.
- Perbandingan isi paket memastikan hanya media target dan metadata paket yang diperlukan yang berubah.
