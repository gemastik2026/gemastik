# Invarian desain Platform dan layanan instansi

Catatan ini memindahkan alasan desain yang sebelumnya berada dalam komentar
source pada SHA `854d135babc8fb47477885f721c0cdd2d5249d5d`. Gunakan bersama
[panduan pengujian Platform](../../systems/platform/docs/testing.md).

## Kontrak MCP dan batas transaksi

- Kelas operasi dinyatakan oleh metadata kontrak. Nama tool dan anotasi MCP
  tidak menjadi dasar klasifikasi. Operasi `unknown` hanya menjadi status
  discovery dan tidak boleh dipublikasikan atau dieksekusi.
- Validasi kontrak dilakukan terhadap revisi terbit, termasuk referensi lintas
  tool pada koneksi yang sama. Tool yang gagal validasi tidak masuk katalog
  model. Tool validasi berkelas draft dan tool rekonsiliasi berkelas read dengan
  kontrak rekonsiliasi yang sesuai.
- Hanya operasi read yang terverifikasi tersedia secara langsung untuk model.
  Operasi draft dan transaksi memakai tool platform yang menjaga persetujuan,
  review, dan idempotensi. Model tidak mengirim berkas maupun kunci idempotensi.
- Izin tool berasal dari revisi yang dipublikasikan. Izin draft yang disimpan
  dalam katalog tidak dapat dipakai sampai publikasi berhasil. Discovery yang
  gagal mempertahankan katalog terbit terakhir.
- Dokumen persyaratan dan lampiran belum disetujui berada di luar konteks model.
  Aksi pembacaan tersendiri memerlukan persetujuan, pemeriksaan ulang dokumen
  setelah persetujuan, dan redaksi sesuai akses. Otorisasi ruang pengetahuan
  dihitung sebelum pemeringkatan relevansi.
- Pemilihan field menggunakan kontrak form, bukan heuristik nama tool. Draft
  sebelumnya boleh dilanjutkan apabila kontrak dan dokumen terkait tetap cocok
  dengan revisi terbit.

Implementasi utama berada pada
[service-contract](../../systems/platform/api/src/conversations/agent/service-contract.ts),
[agent-mcp](../../systems/platform/api/src/conversations/agent/agent-mcp.ts),
[skill-runtime](../../systems/platform/api/src/conversations/agent/skill-runtime.ts)
dan [agent-runtime](../../systems/platform/api/src/conversations/agent/agent-runtime.service.ts).

## Gateway, publikasi dan migrasi

- Kesalahan probe MCP memakai kode kesalahan yang dapat ditampilkan dengan
  aman. Pesan provider yang berpotensi memuat hostname internal atau detail
  kredensial tidak dikirim ke browser.
- Resource UI MCP dieksekusi melalui sandbox host. Akses resource dan tool
  mengikuti koneksi, skill, revisi dan grant sesi yang diterbitkan.
- Penawaran layanan menyimpan revisi, digest, versi aktivasi, dan identitas
  koneksi. Penerimaan memeriksa semua kondisi kembali. Penawaran yang kedaluwarsa,
  didahului perubahan sesi, atau berasal dari tool yang ditarik tidak dapat
  mengaktifkan sesi.
- Migrasi Platform dicatat dengan nama migrasi TypeORM. Penghapusan komentar
  SQL tidak mengubah nama, urutan, maupun token SQL yang dieksekusi. Aturan
  publikasi, rekonsiliasi, penawaran, dan konsolidasi endpoint tetap harus
  diuji pada instalasi baru dan salinan indeks lama.

## Modul NestJS

Token modul dibuat sebagai fungsi konstruktor biasa dengan nama yang sama
seperti modul sebelumnya. Metadata `Module` dipasang menggunakan API Nest.
Konstruktor diperiksa melalui `Reflect.construct`. Dengan demikian resolusi
provider, scope modul, impor, ekspor dan bootstrap tetap mengikuti kontrak Nest.
Middleware HTTP dipasang pada tahap bootstrap semula sehingga urutan parsing
cookie, JSON, URL-encoded dan CORS tetap konsisten.

## React dan tampilan MCP Apps

- Polling mengikat hasil pada identitas job dan halaman. Pergantian job atau
  unmount membatalkan pekerjaan sebelumnya. Respons terlambat tidak boleh
  menimpa hasil job saat ini.
- State pilihan dan tab hasil mengikuti identitas job dan artefak. Perubahan
  snapshot server memperbarui tampilan tanpa mengirim ulang operasi bisnis.
- Logo dinamis dan screenshot melalui API terautentikasi memakai komponen
  Next Image dengan konfigurasi per-instance `unoptimized`. Browser mengambil
  gambar melalui endpoint aslinya dengan cookie sesi.
- MCP Apps menggunakan listener event dari SDK host untuk menerima state dan
  hasil tool, kemudian melepaskan koneksi melalui lifecycle teardown.
  Bundle HTML dihasilkan dari source Vite. Pemeriksaan CI membuat ulang bundle
  dan membandingkannya dengan hasil Git.

## Dependensi dan rilis Python

Lockfile AI Plane dan MinerU dibuat ulang dengan `pip-compile --no-header
--no-annotate --generate-hashes --allow-unsafe`. Lockfile adapter juga memakai
`--extra=test --strip-extras`. Bagian penanda paket unsafe yang masih dicetak
oleh pip-tools dibuang oleh proses generasi. Versi dan hash dependensi yang
ada pada SHA awal dipertahankan.

Dockerfile yang memasang paket Debian memakai snapshot tanggal 17 Desember 2026.
Pilihan tersebut mengikat versi paket ke repositori yang tetap tersedia.
Paket PGDG versi historis diperoleh melalui repositori arsip resmi PostgreSQL.
Pembaruan snapshot dan paket merupakan perubahan dependensi yang perlu diuji
bersama pada image kandidat.
