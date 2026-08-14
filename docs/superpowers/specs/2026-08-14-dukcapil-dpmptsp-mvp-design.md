# Desain MVP Sistem Dukcapil dan DPMPTSP

## Ringkasan

Gemastik akan menambahkan dua sistem instansi mandiri di samping sistem PPID:

- **Sistem Dukcapil**, untuk administrasi kependudukan yang digunakan hampir
  seluruh warga; dan
- **Sistem DPMPTSP**, untuk perizinan nonberusaha serta layanan profesional
  yang menunjukkan orkestrasi persyaratan lebih kompleks.

Pemilihan ini didasarkan pada dua sasaran: dampak warga seluas mungkin dan
demo GEMASTIK yang memperlihatkan satu Gov-Agent melayani beberapa domain
tanpa mengambil alih aturan bisnis instansi. Data MPP Gampil yang diperiksa
pada 14 Agustus 2026 memuat 24 layanan Dukcapil dan 33 layanan DPMPTSP. MVP
tidak mereplikasi seluruh layanan tersebut. Setiap sistem memulai dengan tiga
alur unggulan yang cukup untuk membuktikan pola integrasi end-to-end.

## Tujuan

- Menunjukkan satu Gov-Agent dapat memilih dan memakai kemampuan PPID,
  Dukcapil, atau DPMPTSP berdasarkan kebutuhan warga.
- Memberikan alur warga lengkap dari penjelasan persyaratan, pengumpulan data,
  validasi, persetujuan pengiriman, penerbitan tiket, hingga pelacakan status.
- Mempertahankan instansi sebagai pemilik aturan bisnis, data operasional,
  lampiran privat, proses petugas, dan endpoint MCP-nya.
- Membuat kedua sistem dapat dibangun, dijalankan, diuji, dan di-deploy secara
  mandiri maupun melalui Compose agregat repository.
- Menyediakan demo dengan data sintetis yang menarik tanpa bergantung pada
  akses SIAK, OSS, SIMBG, atau layanan nasional lain.

## Bukan Tujuan

- Menyalin seluruh 57 layanan Dukcapil dan DPMPTSP yang tercantum di MPP.
- Menghubungkan MVP ke SIAK, OSS RBA, SIMBG, MPP Digital, tanda tangan
  elektronik pemerintah, payment gateway, atau layanan produksi lain.
- Menggunakan NIK, dokumen, kredensial, atau data warga nyata dalam seed,
  screenshot, test, maupun demo.
- Membuat keputusan otomatis yang secara hukum harus dilakukan petugas.
- Menambahkan intent router, form khusus instansi, atau aturan bisnis Dukcapil
  dan DPMPTSP ke dalam kode Platform.
- Menyatukan database atau source code ketiga sistem instansi.

## Cakupan Layanan MVP

### Sistem Dukcapil

MVP Dukcapil mencakup:

1. pengurusan akta kelahiran;
2. pengurusan KTP elektronik; dan
3. pindah datang atau pindah keluar antarkabupaten.

Ketiganya mewakili peristiwa hidup, identitas dasar, dan perpindahan domisili.
MCP Dukcapil menjadi sumber kebenaran untuk katalog field, persyaratan dokumen,
validasi, tiket, dan status. Gov-Agent tidak menyimpulkan kelayakan atau
mengubah data warga secara diam-diam.

### Sistem DPMPTSP

MVP DPMPTSP mencakup:

1. surat keterangan penelitian, KKL, atau KKN;
2. izin reklame; dan
3. izin tenaga kesehatan atau tenaga medis.

Ketiganya memberi variasi pemohon individu, organisasi atau usaha, serta
profesional. Persyaratan dan data kanonis tetap dimiliki DPMPTSP. Integrasi
dengan sistem nasional ditampilkan sebagai batas atau handoff yang jujur,
bukan disimulasikan sebagai keberhasilan produksi.

## Arsitektur dan Kepemilikan

Topologi mengikuti batas sistem PPID yang berlaku saat ini:

```text
Warga
  -> Platform Web dan satu Gov-Agent
       -> koneksi MCP PPID      -> Sistem PPID
       -> koneksi MCP Dukcapil  -> Sistem Dukcapil
       -> koneksi MCP DPMPTSP   -> Sistem DPMPTSP

Petugas Dukcapil -> workspace petugas Dukcapil -> API/domain/data Dukcapil
Petugas DPMPTSP  -> workspace petugas DPMPTSP  -> API/domain/data DPMPTSP
```

Setiap sistem baru memiliki batas berikut:

- portal publik minimal untuk katalog layanan dan pelacakan tiket;
- workspace petugas untuk melihat antrean, memeriksa ringkasan berkas, dan
  menetapkan hasil proses;
- API privat sebagai satu-satunya pintu menuju domain service dan data;
- MCP server Streamable HTTP milik instansi untuk integrasi Gov-Agent;
- schema database, migrasi, penyimpanan lampiran, autentikasi, dan secret
  sendiri; dan
- Compose mandiri serta health/readiness endpoint sendiri.

Platform hanya menyimpan URL MCP dan credential terenkripsi per instansi.
Platform tidak menerima credential database instansi, credential API privat,
atau akses langsung ke penyimpanan lampiran. Sistem Dukcapil dan DPMPTSP tidak
mengimpor source aplikasi Platform atau PPID.

Struktur target tingkat atas:

```text
systems/
├── platform/
├── ppid/
├── dukcapil/
│   ├── web/
│   ├── api/
│   ├── mcp-server/
│   ├── contracts/
│   └── docs/
└── dpmptsp/
    ├── web/
    ├── api/
    ├── mcp-server/
    ├── contracts/
    └── docs/
```

Pola teknologi boleh mengikuti sistem PPID untuk menekan variasi operasional,
tetapi tidak dibuat package business-logic bersama. Kontrak lintas batas boleh
diverifikasi dari root; implementasi domain tetap berada di sistem pemiliknya.

## Kontrak MCP

Setiap sistem menerbitkan tiga tool baca umum:

- `<instansi>.list_services` untuk katalog layanan aktif;
- `<instansi>.get_requirements` untuk field, aturan, dokumen, waktu layanan,
  dan batasan yang berlaku; dan
- `<instansi>.get_application_status` untuk status aman berdasarkan tiket dan
  bukti kepemilikan yang sesuai.

Setiap alur transaksi memiliki pasangan validator dan mutation khusus agar
input schema serta document policy tetap ketat.

### Tool transaksi Dukcapil

- `dukcapil.validate_birth_certificate` dan
  `dukcapil.submit_birth_certificate`;
- `dukcapil.validate_e_ktp` dan `dukcapil.submit_e_ktp`; serta
- `dukcapil.validate_migration` dan `dukcapil.submit_migration`.

### Tool transaksi DPMPTSP

- `dpmptsp.validate_research_clearance` dan
  `dpmptsp.submit_research_clearance`;
- `dpmptsp.validate_advertisement_permit` dan
  `dpmptsp.submit_advertisement_permit`; serta
- `dpmptsp.validate_health_worker_permit` dan
  `dpmptsp.submit_health_worker_permit`.

Nama field, enum, pola, batas ukuran, dan persyaratan dokumen ditentukan dalam
kontrak sistem instansi, bukan oleh Platform. Validator menerima draft parsial
untuk menghasilkan field yang kurang dan diagnostik yang dapat diperbaiki.
Mutation melakukan preflight ulang terhadap argumen persis yang akan ditulis.

Semua mutation menggunakan idempotency key dan mengembalikan hasil terstruktur
`submitted`, `duplicate`, atau `unknown`. Hanya `submitted` dan `duplicate`
yang boleh menghasilkan klaim tiket berhasil kepada warga. Perubahan payload
atau lampiran setelah validasi membatalkan fingerprint serta meminta ringkasan
persetujuan baru.

## Model Operasional

Pengajuan baru hanya dibuat setelah warga menyetujui satu ringkasan final.
Status minimum kedua sistem adalah:

```text
submitted -> under_review -> approved
                         \-> rejected
```

`submitted` berarti sistem instansi telah menerima pengajuan dan menerbitkan
tiket. `under_review` berarti petugas telah mengambil atau memeriksa pengajuan.
`approved` dan `rejected` hanya dapat ditetapkan dari workspace petugas, tidak
oleh Gov-Agent. Alasan penolakan yang diperlihatkan kepada warga berasal dari
catatan aman yang dimasukkan petugas.

MVP tidak menyediakan perubahan substansial terhadap pengajuan yang sudah
dikirim. Jika petugas memerlukan koreksi berkas, status aman mengarahkan warga
ke kanal petugas atau pengajuan baru. Alur revisi dua arah dapat menjadi fase
lanjutan setelah enam alur awal stabil.

## Alur Data Warga

1. Warga menjelaskan kebutuhan dengan bahasa natural.
2. Gov-Agent memilih Skill aktif berdasarkan makna percakapan dan katalog
   live, bukan daftar intent yang di-hardcode.
3. Agent membaca persyaratan dari MCP instansi yang sesuai dan menjelaskan
   layanan tanpa mengarang aturan yang tidak tersedia.
4. Agent mengumpulkan data dan meminta validator MCP memeriksa draft setiap
   kali ada perubahan berarti.
5. Lampiran diproses sesuai document policy milik tool mutation yang dipilih.
6. Platform memvalidasi argumen final, menampilkan satu ringkasan persetujuan,
   lalu mengunci payload dan lampiran yang disetujui.
7. MCP instansi melakukan preflight ulang dan meneruskan mutation ke API privat
   dengan idempotency key.
8. API membuat tiket dan timeline awal dalam transaksi database.
9. Petugas memproses tiket dari workspace milik instansinya.
10. Warga meminta status; Gov-Agent memanggil MCP instansi dan hanya
    menampilkan data aman untuk tiket tersebut.

Lampiran privat mengalir ke penyimpanan milik sistem instansi. Log Platform,
MCP, API, dan audit tidak memuat isi dokumen, NIK lengkap, token, atau payload
pribadi mentah.

## Portal dan Workspace Petugas

Kedua sistem menggunakan pola UI yang sama secara konseptual, tanpa berbagi
source business logic:

- halaman publik katalog tiga layanan dan persyaratan ringkas;
- halaman pelacakan tiket dengan verifikasi kepemilikan;
- login petugas;
- daftar antrean dengan filter layanan dan status;
- detail pengajuan dengan data yang dimasking sesuai peran;
- pemeriksaan metadata lampiran melalui akses privat berumur pendek;
- tindakan mulai pemeriksaan, setujui, atau tolak dengan alasan; dan
- audit timeline yang append-only.

Tidak ada tombol petugas yang memanggil MCP. Workspace memanggil API sistemnya
sendiri. MCP adalah kanal integrasi untuk Platform, bukan backend umum untuk
UI internal instansi.

## Model Data Minimum

Masing-masing sistem memiliki tabel atau entitas ekuivalen berikut dalam
schema database terpisah:

- `applications`: tiket, jenis layanan, status, idempotency key, versi, dan
  waktu proses;
- `application_payloads`: nilai kanonis terenkripsi atau terlindungi sesuai
  klasifikasi data sistem;
- `application_documents`: metadata berkas dan referensi objek privat;
- `application_events`: timeline append-only untuk submit, review, dan hasil;
- `officers`: identitas serta peran petugas lokal; dan
- `service_definitions`: katalog aktif, persyaratan, field, serta document
  policy yang dipublikasikan melalui MCP.

Constraint unik idempotency mencegah pengajuan ganda. Status hanya berubah
melalui transition service yang memeriksa versi dan peran. Penghapusan lampiran
dan retensi data mengikuti kebijakan demo eksplisit; tidak ada cascade yang
diam-diam menghilangkan audit wajib.

## Keamanan dan Privasi

- Seed dan test hanya menggunakan identitas serta dokumen sintetis yang jelas
  diberi label demo.
- NIK, nomor kontak, alamat, nomor registrasi profesi, dan data identitas lain
  dimasking di daftar serta log dan hanya dibuka pada detail berotorisasi.
- Lampiran berada di storage privat; URL akses bersifat singkat dan tidak
  disimpan di log atau respons MCP.
- MCP memakai Bearer credential aktif/berikutnya dan mendukung rotasi overlap
  seperti pola PPID.
- MCP tidak memiliki credential database. Ia hanya memiliki credential API
  privat sistem instansinya.
- API menolak actor, role, institution ID, atau status yang dikirim browser
  sebagai sumber otorisasi.
- Pelacakan tiket tidak boleh dapat ditebak hanya dari nomor urut. Selain tiket
  diperlukan bukti kepemilikan atau session binding yang sesuai.
- Agent tidak boleh memutuskan sah/tidak sah, layak/tidak layak, atau
  approved/rejected. Keputusan tersebut tetap tindakan petugas.
- Batas MIME, jumlah, dan ukuran berkas diverifikasi kembali di API, bukan
  hanya pada prompt atau browser.

## Error Handling

- Draft tidak lengkap atau invalid menghasilkan diagnostik field tanpa
  membuat pengajuan.
- Duplicate idempotency key mengembalikan tiket yang sama dan tidak membuat
  baris atau lampiran ganda.
- Kegagalan transport sebelum mutation diterima menghasilkan error layanan
  terbatas dan boleh dicoba kembali hanya bila belum ada kemungkinan write.
- Hasil mutation tidak diketahui setelah dispatch tidak pernah diulang
  otomatis; sistem mengarahkan rekonsiliasi atau handoff petugas.
- Satu MCP instansi tidak tersedia hanya menurunkan layanan instansi tersebut.
  PPID dan instansi lain tetap dapat digunakan.
- Status atau tiket yang tidak cocok dengan bukti kepemilikan menghasilkan
  respons not-found yang tidak membocorkan keberadaan data.
- Berkas gagal dipindahkan ke storage privat membatalkan transaksi submit atau
  masuk rekonsiliasi terkontrol; tiket tidak boleh diklaim lengkap bila berkas
  wajib belum terikat.

## Strategi Pengujian

### Per sistem

- Unit test domain untuk setiap validator, document policy, status transition,
  masking, dan idempotency.
- API test untuk autentikasi MCP, autentikasi petugas, authorization per peran,
  upload privat, submit, duplicate, status, dan keputusan petugas.
- Contract test yang memastikan tool MCP, input/output schema, annotation,
  validator capability, dan manifest tidak berbeda dari implementasi.
- Integration test MCP -> API nyata untuk enam alur submit dan status.
- Migration test yang membuktikan schema Dukcapil dan DPMPTSP tidak memperoleh
  privilege silang ke schema Platform, PPID, atau satu sama lain.
- Browser test untuk katalog, tracking, antrean petugas, detail, approve, dan
  reject pada desktop serta mobile.

### Lintas sistem

- Gov-Agent memilih Skill Dukcapil untuk akta kelahiran, DPMPTSP untuk surat
  penelitian, dan PPID untuk permohonan informasi pada satu sesi percakapan.
- Tool names tetap qualified sehingga dua sistem boleh memiliki nama operasi
  generik tanpa collision.
- Persetujuan final hanya satu kali untuk payload dan attachment fingerprint
  yang sama.
- Penghentian satu MCP tidak menjatuhkan health Platform atau sistem lain.
- Tidak ada credential database instansi di container atau environment
  Platform.
- Compose mandiri tiap sistem dan Compose agregat lolos config validation serta
  health check.

## Skenario Demo GEMASTIK

Demo utama menggunakan satu warga sintetis dan tiga kebutuhan berbeda:

1. warga menanyakan akta kelahiran, dibimbing Dukcapil, mengirim berkas setelah
   satu ringkasan persetujuan, lalu menerima tiket;
2. petugas Dukcapil membuka antrean dan menyetujui pengajuan, kemudian warga
   memeriksa status dari percakapan yang sama;
3. warga meminta surat penelitian atau KKN, agent beralih ke Skill DPMPTSP,
   menemukan persyaratan berbeda, memvalidasi, dan mengirim tiket kedua; serta
4. warga menanyakan dokumen anggaran pemerintah, agent menggunakan pengetahuan
   atau layanan PPID tanpa mencampur data dan tool kedua instansi sebelumnya.

Skenario ini membuktikan satu pengalaman warga, tiga pemilik domain, dua alur
transaksi baru, satu alur informasi, dan isolasi kegagalan antarinstansi.

## Tahapan Implementasi

1. Tetapkan kontrak, fixture sintetis, model status, dan test acceptance kedua
   sistem.
2. Bangun skeleton mandiri Dukcapil dan DPMPTSP beserta migrasi serta API
   privat.
3. Selesaikan tiga alur Dukcapil, workspace petugas, lalu MCP end-to-end.
4. Selesaikan tiga alur DPMPTSP, workspace petugas, lalu MCP end-to-end.
5. Daftarkan dua instansi, koneksi MCP, Skills, dan knowledge source di
   Platform melalui mekanisme manajemen yang sudah ada.
6. Tambahkan Compose agregat, verifikasi isolasi, dan skenario browser demo.

Dukcapil diselesaikan lebih dahulu karena cakupan warganya paling luas dan
menjadi template implementasi kedua. DPMPTSP menyusul dengan persyaratan lebih
bervariasi setelah pola keamanan, idempotency, serta workspace petugas terbukti.

## Kriteria Penerimaan

1. Repository memiliki sistem Dukcapil dan DPMPTSP yang dapat dijalankan
   mandiri tanpa mengimpor source Platform atau PPID.
2. Setiap sistem mendukung tepat tiga layanan MVP yang disepakati, dengan
   persyaratan dan validator milik instansi.
3. Gov-Agent dapat menjelaskan, memvalidasi, meminta satu persetujuan, submit,
   dan melacak masing-masing layanan melalui MCP yang tepat.
4. Mutation invalid tidak pernah mencapai API write, dan mutation duplikat
   mengembalikan tiket yang sama.
5. Petugas, bukan agent, menjadi satu-satunya actor yang dapat menetapkan hasil
   `approved` atau `rejected`.
6. Tidak ada data warga nyata, integrasi produksi nasional, atau klaim
   keberhasilan eksternal palsu dalam MVP.
7. Data, attachment, secret, audit, dan kegagalan runtime terisolasi per
   instansi.
8. Skenario demo tiga instansi berjalan end-to-end dan tetap bekerja untuk dua
   instansi lain ketika satu MCP sengaja dihentikan.
