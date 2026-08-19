# Desain Diagram Orkestrasi Gov-Agent (Gambar 4)

## Tujuan

Mengganti gambar pada Gambar 4 di `Proposal_GEMASTIK_XIX_Gov-Agent.docx` dengan diagram PlantUML yang menjelaskan Gov-Agent sebagai infrastruktur kecerdasan pelayanan publik terfederasi berbasis antarmuka percakapan.

## Ruang Lingkup

- Diagram tidak menyebut nama instansi tertentu.
- Semua label menggunakan bahasa Indonesia.
- Caption dan posisi gambar di dalam dokumen dipertahankan secara semantik, dengan judul yang digeneralisasi agar tidak membatasi Gov-Agent pada contoh layanan saat ini.
- Sumber PlantUML dan hasil render PNG disimpan di repositori agar diagram dapat diperbarui kembali.
- Hanya media yang terhubung ke Gambar 4 yang diganti; perubahan lain pada DOCX tidak boleh terpengaruh.

## Struktur Diagram

Diagram menggunakan activity diagram agar urutan orkestrasi dan eskalasi terlihat langsung dalam satu alur. Diagram tidak memisahkan pengajuan layanan atau pelacakan status sebagai cabang khusus; keduanya merupakan kemungkinan alur yang difasilitasi oleh Service Skill umum.

Alurnya adalah:

1. Warga menyampaikan kebutuhan melalui Antarmuka Percakapan.
2. Gov-Agent memahami maksud, konteks, dan tujuan.
3. Orkestrator memilih satu atau beberapa Service Skill dari ekosistem terfederasi.
4. Service Skill mengorkestrasi sumber pengetahuan, tool institusi, workflow, validasi, konfirmasi, dan operasi terotorisasi.
5. Jika permintaan dapat ditangani sesuai kebijakan, Service Skill menjalankan alur pelayanan publik dan mengembalikan jawaban atau hasil kepada warga.
6. Jika tidak dapat ditangani, interaksi dieskalasikan kepada petugas atau layanan pendamping.
7. Tindakan dicatat untuk audit dan umpan balik.

Service Skill menjadi pengendali setiap jalur. Tool tidak dipilih atau dipanggil secara bebas di luar aturan Service Skill.

## Presentasi Visual

- Orientasi atas-ke-bawah dengan satu decision node untuk kecukupan penanganan.
- Service Skill menjadi satu lapisan orkestrasi umum; jenis layanan tidak digambar sebagai cabang tetap.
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
- Caption Gambar 4 tetap ada dengan judul umum dan gambar baru berada tepat sebelum caption tersebut.
- Perbandingan isi paket memastikan hanya media target dan metadata paket yang diperlukan yang berubah.
