# Desain Pembaruan Screenshot dan Dokumentasi Penggunaan Proposal Gov-Agent

**Tanggal:** 2026-08-17
**Dokumen sasaran:** `Proposal_GEMASTIK_XIX_Gov-Agent.docx`

## Tujuan

Memperbarui seluruh gambar sistem pada bagian **V. Screenshot Prototipe
Aplikasi** agar sesuai dengan antarmuka dan kemampuan Gov-Agent saat ini, lalu
melengkapi bagian **VI. Dokumentasi Penggunaan** dengan alur end-to-end yang
realistis. Screenshot harus berasal dari sistem live dan menggunakan data
fiktif-realistik, bukan fixture, mock, respons statis pengujian, atau halaman
lama yang sudah deprecated.

## Prinsip Dokumentasi

Bagian V dan VI memiliki fungsi yang berbeda:

- Bagian V adalah galeri ringkas antarmuka aktual. Setiap gambar menjelaskan
  fungsi layar, bukan urutan penggunaannya.
- Bagian VI adalah storyboard penggunaan. Gambar dan teks menjelaskan urutan
  aksi, perpindahan peran, perubahan state, serta hasil setiap langkah.
- Screenshot yang sama boleh dirujuk kembali pada kedua bagian. Media disimpan
  satu kali di paket DOCX dan digunakan ulang agar ukuran berkas tetap wajar.
- Setiap gambar memiliki nomor, caption, dan satu paragraf penjelas. Tampilan
  penuh digunakan untuk orientasi; crop terfokus digunakan ketika teks atau
  aksi penting akan terlalu kecil pada halaman A4.
- Tidak ada password, bearer token, cookie, secret, atau kredensial lain yang
  terlihat. Data pribadi yang diperlukan untuk demonstrasi menggunakan
  identitas sintetis dan diberi keterangan sebagai data fiktif-realistik.

## Lingkungan dan Data Demonstrasi

Seluruh alur dijalankan pada stack Gov-Agent, PPID, dan workspace administrasi
yang benar-benar aktif. Sumber data dan tindakan ditulis ke penyimpanan
prototipe melalui UI serta API aplikasi yang normal.

Seluruh aksi yang didokumentasikan dilakukan melalui UI. Data pendukung tidak
boleh diinjeksi langsung ke tabel untuk melewati validasi, konfirmasi, lifecycle,
atau integrasi aplikasi.

Dataset naratif memakai satu identitas fiktif yang konsisten:

- nama: **Nabila Rahmawati**;
- peran: **peneliti kebijakan publik**;
- kontak, alamat, dan identitas lain: nilai sintetis berformat realistis;
- permohonan: **rekapitulasi layanan informasi publik semester pertama 2026**;
- satu nomor tiket dari sistem dipertahankan pada percakapan warga, antrean
  PPID, detail permohonan, persetujuan, dan pengecekan status.

Nomor identitas dan kontak tidak boleh merupakan data anggota tim atau warga
nyata. Caption pengantar bagian VI menyatakan bahwa seluruh data demonstrasi
bersifat fiktif-realistik dan dijalankan pada lingkungan prototipe.

## Struktur Bagian V: Galeri Antarmuka Aktual

Bagian V mengganti seluruh screenshot mockup lama dengan galeri berikut:

1. portal Pemerintah Kabupaten Bojonegoro sebagai titik masuk Gov-Agent;
2. dialog Gov-Agent pada keadaan awal;
3. jawaban Gov-Agent yang menyertakan sumber Knowledge resmi;
4. percakapan permohonan informasi dan rangkuman sebelum konfirmasi;
5. tiket berhasil dibuat dan tampilan pelacakan status;
6. halaman login administrator PPID;
7. detail permohonan pada sistem PPID;
8. halaman login dan dashboard administrator platform;
9. koleksi instansi dan formulir pembuatan instansi;
10. koleksi serta detail koneksi MCP dengan hasil health check/discovery;
11. workspace Knowledge dan Web Scraping milik instansi;
12. AI Skill Creator; dan
13. Skill Editor Manual/Skill Studio.

Galeri hanya memuat state yang berhasil dan representatif. State antara,
dialog konfirmasi, dan perubahan status dijelaskan lebih rinci pada Bagian VI.

## Struktur Bagian VI: Dokumentasi Penggunaan

### Alur 1 — Pertanyaan Informasi Berbasis Knowledge

1. Masyarakat membuka Gov-Agent dari portal layanan pemerintah.
2. Masyarakat menanyakan informasi menggunakan bahasa sehari-hari.
3. Gov-Agent mencari evidence pada Knowledge milik instansi yang relevan.
4. Gov-Agent memberikan jawaban dan menampilkan sumber resmi yang digunakan.

Screenshot minimum: pertanyaan warga serta jawaban lengkap dengan sumber.
Jawaban tidak boleh berasal dari stub atau teks yang disuntikkan untuk
pengujian.

### Alur 2 — Pengajuan dan Pelacakan Permohonan Informasi

1. Masyarakat menanyakan cara mengajukan permohonan informasi publik.
2. Gov-Agent menjelaskan prosedur dan persyaratan dari sumber resmi.
3. Gov-Agent menawarkan untuk membuat permohonan pada percakapan yang sama.
4. Masyarakat menyetujui tawaran tersebut.
5. Gov-Agent mengumpulkan data dan dokumen secara bertahap, menjelaskan field
   yang masih kurang, dan memvalidasi kelengkapan.
6. Gov-Agent menampilkan rangkuman permohonan, tujuan tindakan, serta data yang
   akan dikirim.
7. Masyarakat memberikan konfirmasi eksplisit.
8. Gov-Agent memanggil tool MCP PPID, lalu menampilkan nomor tiket resmi dari
   sistem PPID.
9. Pada kunjungan berikutnya yang dinarasikan sebagai beberapa hari kemudian,
   masyarakat meminta status menggunakan nomor tiket tersebut.
10. Gov-Agent menampilkan status yang dikembalikan oleh sistem PPID.

Screenshot minimum: panduan prosedur, tawaran pengajuan, satu state pengisian,
rangkuman/konfirmasi, hasil submit, dan hasil cek status. Waktu demonstrasi tidak
dipalsukan; frasa “beberapa hari kemudian” digunakan sebagai transisi skenario
tanpa mengubah timestamp sistem.

### Alur 3 — Persetujuan oleh Administrator PPID

1. Administrator PPID membuka halaman login dan melakukan autentikasi.
2. Administrator membuka antrean permohonan.
3. Administrator membuka tiket yang sama dengan Alur 2 dan memeriksa data,
   dokumen, serta rincian permohonan.
4. Administrator memilih **Setujui**, menambahkan jawaban tertulis yang
   relevan, lalu mengonfirmasi persetujuan.
5. Sistem menampilkan status permohonan sebagai selesai/disetujui.
6. Satu screenshot penutup menunjukkan Gov-Agent membaca status terbaru
   tersebut untuk warga.

Screenshot minimum: login PPID, detail permohonan sebelum tindakan, dialog
persetujuan, dan hasil sesudah persetujuan.

### Alur 4 — Onboarding Instansi dan Koneksi MCP oleh Admin Platform

1. Administrator platform melakukan login.
2. Administrator membuka koleksi **Instansi** dan memilih **Buat instansi**.
3. Administrator mengisi nama dan slug instansi yang realistis.
4. Setelah instansi tersimpan, administrator membuka **Integrasi MCP**.
5. Administrator membuat koneksi MCP dengan pemilik instansi yang baru dibuat,
   endpoint aktual, dan metode autentikasi yang sesuai. Token tetap tertutup.
6. Administrator menjalankan health check dan discovery.
7. Dokumentasi menampilkan koneksi sehat serta tool yang berhasil ditemukan.

Instansi baru yang digunakan adalah **PPID Pelaksana Dinas Perpustakaan dan
Kearsipan Kabupaten Bojonegoro**. Sebagai unit PPID Pelaksana, instansi tersebut
disambungkan ke endpoint MCP PPID yang benar-benar live pada stack. Skenario
tidak memakai reference adapter, endpoint fiktif, atau endpoint milik domain
layanan yang tidak sesuai.

### Alur 5A — Menambahkan Regulasi melalui Web Scraping

Administrator institusi menggunakan sumber resmi berikut:

`https://ppid.bojonegorokab.go.id/regulasi/peraturan-komisi-informasi-no1-tahun-2013-2013-prosedur-penyelesaian-sengketa-informasi-publik`

Dokumen sasaran adalah PDF yang diakses melalui tombol biru **Download PDF**
pada halaman tersebut.

1. Dokumentasi menunjukkan halaman sumber resmi dan tombol PDF.
2. Administrator membuka `Knowledge → Web Scraping` pada workspace PPID.
3. Browser menyelesaikan target tombol **Download PDF** menjadi URL PDF resmi,
   lalu URL tersebut digunakan sebagai target Scrape. PDF tidak diunduh lalu
   diunggah ulang secara manual.
4. Administrator menjalankan pekerjaan Scrape terhadap PDF resmi.
5. Administrator memantau status pekerjaan dan meninjau hasil ekstraksi.
6. Administrator memilih hasil yang benar, menjalankan **Keep**, dan membuka
   Knowledge Item yang terbentuk.
7. Administrator memastikan dokumen terindeks, berstatus **Published** pada UI,
   dan melayani runtime Knowledge.

Screenshot minimum: sumber eksternal, formulir Scrape, pekerjaan berjalan atau
selesai, review hasil, dan Knowledge Item yang siap melayani runtime.

### Alur 5B — Membuat Skill dengan AI dan Editor Manual

Alur Skill merupakan aktivitas terpisah dan tidak memiliki hubungan semantik
dengan regulasi yang ditambahkan pada Alur 5A. Prompt Creator, deskripsi Skill,
file hasil, dan narasi proposal tidak boleh menyatakan bahwa Skill dibuat dari
regulasi tersebut.

Skill baru yang digunakan adalah **Pelacakan Riwayat Permohonan PPID**, yaitu
Skill berbasis deskripsi operasional admin dan tool MCP baca-saja untuk mencari
riwayat/status permohonan.

1. Administrator membuka koleksi **Skills** pada workspace PPID.
2. Administrator memilih jalur AI Skill Creator dan menjelaskan perilaku Skill
   dengan bahasa operasional.
3. Creator menyusun paket Skill, menggunakan referensi MCP yang relevan,
   menjalankan evaluasi, dan menampilkan hasil validasi.
4. Administrator menyimpan draft Skill.
5. Administrator membuka Skill yang sama melalui Skill Editor Manual.
6. Dokumentasi menunjukkan file tree, `SKILL.md`, referensi MCP, serta kontrol
   validasi pada editor.
7. Administrator melakukan penyuntingan kecil yang bermakna, memvalidasi,
   menyimpan revisi, dan menerbitkan Skill.

Screenshot minimum: prompt Creator, aktivitas/hasil Creator, draft tersimpan,
Skill Editor Manual, hasil validasi, dan state setelah publikasi.

## Arsitektur Pengambilan Screenshot

- Gunakan browser desktop dengan viewport konsisten dan skala 100%.
- Ambil screenshot dari aplikasi live setelah setiap milestone berhasil.
- Browser session dipisahkan per aktor: warga, admin PPID, admin platform, dan
  admin institusi. State autentikasi tidak dicampur.
- Nama berkas memakai nomor urut dan slug deskriptif agar pemetaan ke DOCX
  deterministik.
- Screenshot disimpan sebagai artefak kerja; hanya gambar yang dipakai dalam
  DOCX yang ditambahkan ke paket Office Open XML.
- Crop hanya membuang area yang tidak relevan. Crop tidak boleh mengubah teks,
  status, tanggal, atau hasil sistem.

## Mutasi DOCX

Dokumen kerja saat ini menjadi sumber utama karena sudah memiliki perubahan
lokal yang tidak identik dengan `HEAD`. Mutasi tidak boleh meregenerasi dokumen
dari fixture legacy atau menimpa perubahan tersebut.

Transformasi membuat kandidat DOCX baru dan mengganti node di antara heading
**V. Screenshot Prototipe Aplikasi** dan **VII. Target Pengguna**. Konten di luar
rentang itu, termasuk gambar bukti PPID, diagram arsitektur, tabel, sitasi,
footer, style, numbering, serta metadata lain, dipertahankan.

Transformasi harus:

1. memvalidasi bahwa heading V, VI, dan VII masing-masing muncul satu kali;
2. menambahkan media, relationship, dan content type yang diperlukan;
3. menggunakan ulang relationship gambar ketika screenshot yang sama muncul di
   bagian V dan VI;
4. mempertahankan proporsi gambar dan lebar aman halaman A4;
5. menulis caption serta paragraf penjelas dengan style dokumen yang ada;
6. menghasilkan kandidat sementara, memverifikasinya, lalu mengganti dokumen
   sasaran secara atomik.

## Penanganan Kegagalan

- Jika layanan live, MCP, scraping, indexing, atau AI Creator gagal, jangan
  mengganti hasil dengan mock. Diagnosis dilakukan pada stack yang sama dan
  screenshot baru diambil setelah pemulihan.
- Jika jawaban Gov-Agent tidak memiliki sumber Knowledge, alur dianggap belum
  memenuhi syarat.
- Jika pengajuan tidak menghasilkan tiket PPID, screenshot submit tidak boleh
  digunakan.
- Jika endpoint MCP tidak sehat atau discovery tidak menemukan tool, skenario
  onboarding belum selesai.
- Jika Scrape tidak menemukan PDF dari tombol resmi, browser digunakan untuk
  menyelesaikan URL tombol dan URL PDF tersebut diproses sebagai target Scrape.
- Jika Creator belum menghasilkan paket valid, jangan menampilkan state tersebut
  sebagai selesai. Perbaikan dilakukan melalui interaksi Creator yang normal.

## Verifikasi dan Kriteria Selesai

### Verifikasi Alur Live

- jawaban informasi memiliki citation/sumber Knowledge yang dapat dibuka;
- pengajuan menghasilkan tiket nyata pada sistem prototipe;
- tiket yang sama terlihat dan dapat disetujui pada sistem PPID;
- pengecekan status memakai hasil dari MCP PPID;
- instansi baru tersimpan dan koneksi MCP menunjukkan health/discovery yang
  berhasil;
- PDF regulasi berasal dari tombol resmi, menghasilkan Knowledge Item, dan
  mencapai state terindeks/terbit;
- Skill baru dihasilkan Creator, dapat dibuka di editor manual, lolos validasi,
  tersimpan, dan diterbitkan;
- Skill tidak merujuk Knowledge regulasi pada Alur 5A.

### Verifikasi Dokumen

- paket DOCX lolos `unzip -t` dan dapat dibuka kembali;
- teks hasil ekstraksi memuat kelima alur, Web Scraping, AI Skill Creator, dan
  Skill Editor Manual;
- tidak ada caption lama yang mendeskripsikan UI deprecated;
- seluruh gambar terbaca pada ukuran cetak A4 dan tidak terpotong;
- tidak ada password, bearer token, NIK anggota tim, atau data pribadi nyata;
- konversi LibreOffice ke PDF berhasil tanpa halaman kosong, gambar hilang,
  tabel rusak, atau caption terpisah secara tidak wajar dari gambarnya;
- bagian VII dan Daftar Pustaka tetap berada setelah dokumentasi penggunaan.

## Di Luar Cakupan

- mendesain ulang UI aplikasi;
- mengubah perilaku bisnis Gov-Agent, PPID, Knowledge, MCP, atau Skill Creator;
- memakai mockup baru sebagai pengganti screenshot live;
- mengklaim data fiktif sebagai transaksi warga nyata; dan
- membuat hubungan antara regulasi hasil scraping dan Skill baru.
