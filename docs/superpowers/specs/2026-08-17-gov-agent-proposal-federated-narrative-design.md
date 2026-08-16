# Desain Reposisi Narasi Proposal Gov-Agent

**Tanggal:** 2026-08-17

**Dokumen sasaran:** `Proposal_GEMASTIK_XIX_Gov-Agent.docx`

## Tujuan

Merevisi proposal agar Gov-Agent tampil sebagai platform AI agentik terfederasi
untuk layanan publik lintas instansi. PPID, Dukcapil, dan DPMPTSP diposisikan
setara sebagai prototipe integrasi. Wawancara, data, dan dokumentasi PPID tetap
digunakan sebagai bukti lapangan tanpa menempatkan PPID sebagai studi kasus
utama.

## Posisi Narasi

Narasi memakai pendekatan *platform-first*:

1. fragmentasi layanan publik dijelaskan sebagai masalah lintas instansi;
2. wawancara, data layanan, dan dokumentasi percakapan PPID digunakan sebagai
   bukti konkret atas masalah tersebut;
3. Gov-Agent diperkenalkan sebagai lapisan orkestrasi yang menghubungkan warga
   dengan kemampuan layanan milik masing-masing instansi; dan
4. prototipe integrasi PPID, Dukcapil, serta DPMPTSP menunjukkan bahwa pola
   tersebut dapat digunakan lintas domain layanan.

Istilah “terfederasi” merujuk pada integrasi antarsistem institusi melalui
Service Skill dan Institution Adapter/MCP. Setiap instansi tetap mengelola
sistem, data, proses petugas, dan kewenangannya, sedangkan masyarakat mendapat
satu pengalaman percakapan melalui Gov-Agent.

## Cakupan Prototipe

Proposal memuat tiga domain prototipe:

- PPID: permohonan informasi, keberatan informasi, dan pelacakan status;
- Dukcapil: akta kelahiran, KTP elektronik, dan pindah domisili; serta
- DPMPTSP: rekomendasi penelitian/KKN, izin reklame, dan izin tenaga kesehatan.

PPID, Dukcapil, dan DPMPTSP disebut secara konsisten sebagai prototipe integrasi.
Penjelasan batasan cukup disampaikan sekali dan tidak diulang secara defensif.

## Peran Bukti PPID

Seluruh bukti PPID yang telah ada dipertahankan:

- hasil wawancara dengan pihak PPID Kabupaten Bojonegoro;
- data layanan tahun 2025 dan Januari–Juli 2026;
- enam dokumentasi percakapan masyarakat dengan petugas;
- bukti kesiapan kelembagaan dan ruang layanan; serta
- indikator kelengkapan permohonan sebagai baseline dampak.

Bukti tersebut dibingkai sebagai bukti lapangan terhadap kebutuhan platform,
bukan sebagai penanda bahwa PPID lebih utama daripada prototipe integrasi lain.

## Skill Creator

Skill Creator ditampilkan sebagai kemampuan utama untuk memperluas platform.
Fitur ini membantu administrator nonteknis menerjemahkan SOP dan penjelasan
proses layanan ke bentuk yang dapat dipahami serta dijalankan Gov-Agent, meliputi:

- tujuan dan tahapan layanan;
- data serta dokumen yang diperlukan;
- aturan validasi;
- tool institusi yang boleh digunakan;
- kebutuhan konfirmasi pengguna; dan
- skenario pengujian perilaku Skill.

AI membantu proses penerjemahan dan penyusunan, sedangkan administrator tetap
meninjau, memvalidasi, menyimpan, dan menerbitkan Service Skill.

## Perubahan Struktur Proposal

- **Latar Belakang:** bergerak dari masalah fragmentasi lintas instansi menuju
  bukti lapangan PPID, kemudian kebutuhan platform terfederasi.
- **Tujuan dan Manfaat:** mencakup integrasi lintas instansi, perluasan layanan
  melalui Skill Creator, dan manfaat bagi administrator institusi.
- **Batasan Sistem:** proof of concept mencakup tiga domain prototipe dan
  menegaskan keputusan administratif tetap berada pada instansi.
- **Implementasi/Solusi:** menonjolkan orkestrasi Gov-Agent, Service Skill,
  Institution Adapter/MCP, Skill Creator, dan isolasi antarinstansi.
- **Proses Bisnis:** menjelaskan alur umum dari kebutuhan warga, pemilihan Skill,
  validasi, konfirmasi, eksekusi pada sistem instansi, hingga pelacakan status;
  contoh tiap instansi dibuat singkat.
- **Kesiapan dan Risiko:** disusun pada tingkat platform dengan contoh ketiga
  domain, termasuk isolasi kegagalan satu koneksi dari layanan lain.
- **Dampak dan Evaluasi:** mempertahankan baseline PPID serta menambahkan
  keberhasilan orkestrasi lintas instansi dan pembuatan Skill oleh admin.
- **Screenshot dan Dokumentasi Penggunaan:** seluruh gambar PPID yang ada tetap
  dipertahankan sebagai dokumentasi prototipe integrasi PPID. Narasi setelah
  rangkaian gambar menjelaskan prototipe integrasi lintas instansi dan Skill
  Creator tanpa menyebut PPID sebagai studi kasus utama atau mewajibkan gambar
  baru.
- **Target Pengguna:** mencakup masyarakat, petugas lintas instansi,
  administrator institusi nonteknis, administrator platform, dan pemerintah
  daerah.

## Gaya Penulisan

- Ringkas, percaya diri, dan berorientasi manfaat.
- Tidak mengulang caveat atau rincian defensif.
- Tidak mengubah angka, hasil wawancara, sumber, atau bukti PPID.
- Tidak menggunakan frasa yang memberi hierarki antartiga prototipe, termasuk
  “studi kasus utama” dan “dasar studi kasus”.
- Tidak menggunakan klaim produksi untuk integrasi yang masih berupa prototipe.
- Menjelaskan teknologi hanya sejauh mendukung nilai platform dan Smart
  Governance.

## Verifikasi Dokumen

Setelah penyuntingan:

1. ekstrak ulang teks DOCX dan periksa konsistensi istilah PPID, Dukcapil,
   DPMPTSP, federasi, dan Skill Creator;
2. pastikan seluruh angka serta sitasi PPID tetap ada dan tidak berubah;
3. periksa bahwa tujuan, batasan, proses bisnis, evaluasi, dan target pengguna
   telah konsisten dengan cakupan tiga domain;
4. pastikan frasa “studi kasus utama” dan “dasar studi kasus” tidak ditemukan;
5. konversi DOCX ke PDF dan periksa jumlah halaman, tabel, gambar, pemenggalan
   halaman, serta keterbacaan visual; dan
6. pastikan file dapat dibuka kembali tanpa kerusakan paket Office Open XML.
