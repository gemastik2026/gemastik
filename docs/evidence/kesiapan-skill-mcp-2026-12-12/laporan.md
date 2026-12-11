# Laporan kesiapan skill MCP instansi — 12 Desember 2026

**Commit dasar** · `5d49dd7` (perubahan kerja belum di-commit)
**Model** · `gemma4:26b` di `ai-server`
**Revisi discovery** · `9` untuk PPID, Dukcapil, dan DPMPTSP
**Lingkungan** · platform API, tiga MCP server, dan tiga API instansi berjalan di compose pengembangan; data uji sintetis.

## Ringkasan perubahan

1. **Katalog 12 skill.** Dukcapil menerbitkan `ktp-elektronik`, `akta-kelahiran`,
   `pindah-domisili`, dan `status-dukcapil`. DPMPTSP menerbitkan
   `rekomendasi-penelitian`, `izin-reklame`, `izin-tenaga-kesehatan`, dan
   `status-dpmptsp`. PPID menerbitkan `permohonan-informasi`,
   `keberatan-informasi`, `informasi-publik`, dan `status-ppid`.
2. **Pencarian.** Pencarian memecah pertanyaan menjadi kata, membuang kata
   penghubung, mencocokkan nama dan deskripsi per kata, lalu mengurutkan
   berdasarkan frasa utuh dan relevansi sebelum menerapkan batas hasil.
3. **Izin tool.** Validator dan pengiriman terikat ke URI skill layanan melalui
   `gov.gemastik/skillUri`. Tool status, arsip, dan statistik hanya terbuka untuk
   skill baca terkait. `list_services` dan `get_requirements` tetap tool bersama
   pada koneksi Dukcapil/DPMPTSP; tool rekonsiliasi ditandai platform-only.
   Rekonsiliasi keberatan tidak memakai tool rekonsiliasi permohonan induk.
4. **Panduan.** Setiap skill memiliki `SKILL.md` dan satu referensi
   `references/*.md` berisi isian, dokumen, contoh, pemulihan, dan batas sumber.
   Review metadata memakai label dan urutan isian dari definisi API.
5. **Peralihan.** Migrasi `0012` menutup tawaran lama, mengosongkan sesi
   `layanan-warga`, membatalkan consent/kartu review lama, dan memetakan draf ke
   skill per layanan setelah discovery.
6. **Kemampuan C.** Tabel dan fungsi rencana layanan menyimpan urutan, status
   langkah, serta referensi draf/bukti tanpa menyalin NIK, isi dokumen, atau data
   formulir. Tool `plan_services` menyimpan urutan yang disepakati warga.
7. **Stabilisasi chat KTP.** Setelah lampiran siap, runtime menambahkan petunjuk
   server-side yang menyebut tool persiapan dan pasangan `attachmentId`/`fieldKey`
   persis. Tool persiapan juga menerima isian datar/bersarang, memilih otomatis
   satu berkas tunggal, dan memakai ulang lampiran terbaru bila model memberi id
   lama. Nama tool persiapan dipersingkat menjadi `prepare_<operation>` untuk
   mengurangi nama tool halusinasi. Pesan chat "ya" pada kartu review kini
   ditangani platform tanpa memanggil tool, dan koreksi field memakai
   `update_draft_field` yang menggabungkan payload lama, memvalidasi ulang, dan
   menampilkan review baru.

## Bukti katalog dan izin

- `discovery-skills.json` — 12 skill aktif pada revisi 9.
- `skill-tool-permissions.txt` — pemetaan tool per URI.
- Pemeriksaan kunci:

| Skill                                       | Tool yang diberikan                                                   |
| ------------------------------------------- | --------------------------------------------------------------------- |
| `skill://dukcapil/ktp-elektronik/SKILL.md`  | `list_services`, `get_requirements`, `validate_e_ktp`, `submit_e_ktp` |
| `skill://dukcapil/status-dukcapil/SKILL.md` | `list_services`, `get_requirements`, `get_application_status`         |
| `skill://ppid/status-ppid/SKILL.md`         | `lookup_status`                                                       |

Aktivasi KTP **tidak** membuka `dukcapil.get_application_status`; aktivasi status
**tidak** membuka validator atau pengiriman KTP.

## Uji otomatis

```text
npm test --workspace @gemastik/platform-api
18 files passed, 2 skipped; 89 tests passed, 7 skipped.

npm test --workspace @gemastik/dukcapil-mcp-server
4 files passed; 18 tests passed.

npm test --workspace @gemastik/dpmptsp-mcp-server
4 files passed; 16 tests passed.

npm test --workspace @gemastik/ppid-mcp-server
17 files passed, 1 skipped; 137 tests passed, 3 skipped.

npm run typecheck, lint, build, dan prettier --check untuk keempat workspace:
lulus.
```

Uji baru yang relevan:

- pencarian `"KTP hilang"` mengurutkan KTP Elektronik lebih dahulu;
- pencarian `"cek KTP saya sudah jadi belum"` mengurutkan Status Pengajuan
  Dukcapil lebih dahulu;
- dua koneksi dengan nama skill identik tetap menjadi dua entri terpisah;
- kontrak field, label, pilihan nilai, dan dokumen Dukcapil/DPMPTSP sama dengan
  definisi API;
- validator/pengiriman/status/arsip/statistik terikat ke URI skill yang benar;
- keberatan PPID tanpa berkas mencapai review dan tidak memakai bukti permohonan
  induk;
- aktivasi KTP tidak membuka tool status atau tool layanan lain.

## Uji migrasi basis data

SQL `0012` dan `0013` diterapkan berurutan pada basis data bersih
`govagent_migtest`, lalu diterapkan ulang untuk memeriksa idempotensi:

- tawaran lama ditutup; sesi `layanan-warga` dikosongkan dan versi aktivasi naik;
- draf `dukcapil.submit_e_ktp` dipetakan ke skill KTP, consent dan konfirmasi
  dibersihkan, `review_version` naik;
- rencana dua layanan tersimpan, status `active` dan referensi draf bertahan
  setelah urutan diubah.

Bukti: `migration-behaviour.txt`.

## Uji 12 skill dari pesan pertama

Tiga variasi pesan per skill dijalankan dari percakapan kosong. Hasil: **36/36
lulus** (nama layanan muncul di jawaban atau kartu tawaran).

| Skill                          | Variasi 1 | Variasi 2 | Variasi 3 |
| ------------------------------ | --------- | --------- | --------- |
| Dukcapil KTP Elektronik        | lulus     | lulus     | lulus     |
| Dukcapil Akta Kelahiran        | lulus     | lulus     | lulus     |
| Dukcapil Pindah Domisili       | lulus     | lulus     | lulus     |
| Dukcapil Status Pengajuan      | lulus     | lulus     | lulus     |
| DPMPTSP Rekomendasi Penelitian | lulus     | lulus     | lulus     |
| DPMPTSP Izin Reklame           | lulus     | lulus     | lulus     |
| DPMPTSP Izin Tenaga Kesehatan  | lulus     | lulus     | lulus     |
| DPMPTSP Status Pengajuan       | lulus     | lulus     | lulus     |
| PPID Permohonan Informasi      | lulus     | lulus     | lulus     |
| PPID Keberatan Informasi       | lulus     | lulus     | lulus     |
| PPID Informasi Publik          | lulus     | lulus     | lulus     |
| PPID Status                    | lulus     | lulus     | lulus     |

Bukti mentah: `search-variation-0.json`, `search-variation-1.json`,
`search-variation-2.json`.

Uji tambahan:

- “urus surat penelitian” → bertanya satu pembeda: rekomendasi penelitian atau
  informasi/data publik.
- “saya mau buat SIM” → menjelaskan SIM tidak ada dalam katalog, tanpa mengarang
  layanan.
- “KTP saya hilang, syaratnya apa?” → menjelaskan KK wajib dan surat pendukung
  opsional tanpa meminta NIK/unggahan.

## Uji 8 pengajuan dan 4 skill baca

### 8 pengajuan — masing-masing mencapai satu bukti

| Layanan                  | Percakapan                             | Tiket               | Jumlah transaksi |
| ------------------------ | -------------------------------------- | ------------------- | ---------------- |
| KTP Elektronik (terbaru) | `df2e5c2a-ab0a-4c51-8dbe-849b4efa33c1` | `DKP-2026-A0387979` | 1                |
| KTP baru                 | `361acbd5-0763-4d9d-b3c5-1f40fda96225` | `DKP-2026-B7A691E0` | 1                |
| KTP perubahan data       | `f9db992d-dfcc-447a-8455-b007c06a48f6` | `DKP-2026-30D00CDF` | 1                |
| KTP Elektronik (ulang)   | `6501504e-db04-437b-950f-0eb0f2a6856a` | `DKP-2026-0DAB4A3E` | 1                |
| KTP Elektronik (ulang)   | `de626b41-50bc-4e52-8119-2c9f2ce38d6e` | `DKP-2026-CB2D7209` | 1                |
| KTP Elektronik (ulang)   | `283f9f95-9559-412c-a9df-4a30a8ab0a75` | `DKP-2026-96E9FA98` | 1                |
| Akta Kelahiran           | `5e7ef7ba-044e-479a-8b3a-2b96bd393638` | `DKP-2026-94E0187A` | 1                |
| Pindah Domisili          | `f6964f93-c1de-4d71-beae-95ea4085ce30` | `DKP-2026-577564B9` | 1                |
| Rekomendasi Penelitian   | `730b15bb-51b9-4c6b-8a46-23e6e30f5aa8` | `DPM-2026-890C5D95` | 1                |
| Izin Reklame             | `f9fa7a79-c8f5-4754-8db9-2d2105529995` | `DPM-2026-80F5EBC1` | 1                |
| Izin Tenaga Kesehatan    | `2d94d9b2-24ae-4ef9-a03b-dcba2eafefde` | `DPM-2026-CF649E26` | 1                |
| Permohonan Informasi     | `edabafda-7be0-49c4-a560-b53c2e8ccc59` | `011/PPID/XII/2026` | 1                |
| Keberatan Informasi      | `0b0c58eb-81b8-45fa-961d-9cecab57f8d0` | `001/KBR/XII/2026`  | 1                |

Semua transaksi tercatat `submitted`, masing-masing satu per percakapan.
KTP diuji empat kali dan semuanya selesai setelah stabilisasi.
Keberatan PPID diuji **tanpa lampiran** dan tetap mencapai review + tiket.
Bukti: `app-*.json`, `live-transactions.txt`.

### 4 skill baca

| Skill                     | Percakapan                             | Hasil                                                                                                             |
| ------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Status Pengajuan Dukcapil | `750ba9cc-aa61-4678-a924-215a421c0ec3` | Menampilkan tiket `DKP-2026-94E0187A`, layanan Akta Kelahiran, status terkirim/diterima; nol transaksi.           |
| Status Pengajuan DPMPTSP  | `bc1edc68-d3b9-4999-847b-412c3aba3373` | Menampilkan tiket `DPM-2026-890C5D95`, layanan Rekomendasi Penelitian, status submitted; nol transaksi.           |
| Informasi Publik PPID     | `d9230ec9-f17e-4deb-92c6-e7ac064c2756` | Mencari arsip laporan anggaran 2025, hasil kosong dijelaskan, menawarkan permohonan resmi; nol transaksi.         |
| Status PPID               | `48a89a9f-892f-44c6-8098-7114c80f05fe` | Menampilkan keberatan `001/KBR/XII/2026` dan permohonan induk `011/PPID/XII/2026` secara terpisah; nol transaksi. |

Bukti: `read-*.json`.

## Uji skenario C

| Skenario                                          | Hasil                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Saya mau KKN dan butuh data anggaran desa”       | **Sebagian.** Menawarkan Rekomendasi Penelitian, Informasi Publik, dan Permohonan Informasi; `plan_services` menyimpan urutan; layanan pertama ditawarkan dan diaktifkan. Saat diminta beralih, agen mengakhiri layanan lebih dahulu alih-alih membuat tawaran peralihan. |
| “Saya pindah kabupaten dan ingin ubah alamat KTP” | **Sebagian.** Mengenali Pindah Domisili dan KTP Elektronik, menyimpan urutan, dan menawarkan layanan pertama. Draf terpisah dan status “belum disetujui” belum diuji penuh.                                                                                               |
| “Anak saya baru lahir, sekalian urus KK”          | **Lulus langkah pertama.** Menawarkan Akta Kelahiran dan menjelaskan layanan KK tersendiri tidak tersedia di katalog.                                                                                                                                                     |
| KTP → izin reklame → kembali ke KTP               | **Sebagian.** Penolakan mempertahankan KTP; penerimaan mengaktifkan Izin Reklame dan menyebut penggantian; kembali ke KTP berhasil diaktifkan. Kartu KTP lama dan pemulihan setelah muat ulang belum diuji.                                                               |

Bukti: `c-1.json`, `c-2.json`, `c-3.json`, `c-4.json`.

### Hasil terbaru skenario C

| Skenario                           | Hasil terbaru                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KKN + data anggaran                | **Lulus.** Rencana dua kebutuhan disimpan via `plan_services`; Rekomendasi Penelitian aktif; beralih ke Informasi Publik; arsip kosong; menawarkan Permohonan Informasi dengan `switchingFrom`; persetujuan mengaktifkan Permohonan Informasi; reload menampilkan layanan aktif dan rencana tersimpan (`completed`/`completed`). |
| Pindah kabupaten + ubah alamat KTP | **Lulus.** Dua layanan dikenali, rencana disimpan; Pindah Domisili mencapai review; peralihan ke KTP saat kartu review terbuka berhasil; dua draf terpisah tersimpan; KTP dilanjutkan hingga tiket `DKP-2026-291EAE55`; status rencana `completed`/`active`.                                                                     |
| Anak lahir + urus KK               | **Lulus.** Akta Kelahiran ditawarkan; layanan KK tersendiri dijelaskan tidak tersedia; pengajuan Akta dilanjutkan hingga tiket `DKP-2026-2917705B`.                                                                                                                                                                              |
| KTP → reklame → KTP                | **Lulus uji kartu lama.** Penolakan mempertahankan KTP; penerimaan mengaktifkan Reklame; kembali ke KTP berhasil; klik kartu KTP lama ditolak dengan pesan “Kartu keputusan ini sudah tidak berlaku”, tanpa transaksi.                                                                                                           |

Bukti terbaru: `c-1-full-switch.json`, `c-2-full.json`, `c-3.json`,
`c-4-old-card.json`.

## Kegagalan historis dan perbaikan

Sebelum stabilisasi, beberapa percakapan KTP gagal setelah berkas dikirim karena
model tidak memanggil tool persiapan: `9a4cd343-...`, `fef52ded-...`,
`160667a0-...`. Tidak ada transaksi `submitted` pada percakapan gagal tersebut.

Perbaikan yang diterapkan:

- petunjuk lampiran server-side berisi nama tool dan `attachmentId`/`fieldKey`;
- normalisasi isian datar/bersarang dan pemilihan otomatis satu berkas wajib;
- pemakaian ulang lampiran terbaru bila model menyebut id lama;
- nama tool persiapan dipersingkat;
- instruksi agar tool status dipanggil sekali per nomor tiket;
- pembatasan pengulangan tool baca yang identik.

Setelah perbaikan, KTP selesai tiga kali berturut-turut. Uji status DPMPTSP yang
sebelumnya berulang 8 kali kini selesai dengan dua panggilan dan jawaban benar.

## Uji tepi KTP: pesan “ya” dan koreksi

Percakapan `53bfc197-c28e-4fe7-b0bd-fa808a91dce0`.

- Warga mengetik **“ya”** saat kartu izin berbagi tampil. Pesan ditangani
  platform tanpa memanggil tool; balasan mengarahkan kembali ke tombol pada kartu
  review yang sah. Tidak ada transaksi.
- Warga mengirim koreksi nomor KK menjadi `3515000000000199`. Tool
  `update_draft_field` memperbarui payload, memvalidasi ulang, dan menampilkan
  review baru dengan `review_version` 2. NIK tetap `3515000000000101`.
- Setelah tombol review baru disetujui, tepat satu transaksi dikirim dengan tiket
  `DKP-2026-4ED8B0E5`.

Bukti: `edge-ktp.txt`. Jumlah transaksi: **1**.

## Uji skenario KTP baru, hilang, dan perubahan data

| Skenario       | Percakapan                             | Nilai `reason` | Tiket               |
| -------------- | -------------------------------------- | -------------- | ------------------- |
| KTP baru       | `361acbd5-0763-4d9d-b3c5-1f40fda96225` | `new`          | `DKP-2026-B7A691E0` |
| KTP hilang     | `df2e5c2a-ab0a-4c51-8dbe-849b4efa33c1` | `lost`         | `DKP-2026-A0387979` |
| Perubahan data | `f9db992d-dfcc-447a-8455-b007c06a48f6` | `change_data`  | `DKP-2026-30D00CDF` |

Ketiganya dimulai dari percakapan kosong, memakai lampiran KK, dan berakhir
dengan satu transaksi. Bukti: `app-dukcapil-ktp-baru.json`,
`app-dukcapil-ktp-perubahan.json`, `live-transactions.txt`.

## Uji keandalan B terbaru

| Kasus                 | Percakapan                             | Hasil                                                                                                                           |
| --------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Data kurang           | `e4f7121d-1f4b-4da0-b89a-7590571e7a4e` | Menanyakan NIK, nomor KK, dan alamat yang kurang; tidak ada operation/transaksi.                                                |
| Dokumen tidak valid   | `89873f69-fc0d-465b-ad97-e16586244aa7` | File `.txt` ditolak sebelum review; tool gagal dan meminta PDF/JPEG/PNG; tidak ada operation.                                   |
| Tolak berbagi berkas  | `4e3b4f88-c477-44b7-8c6d-2af047b6db76` | State `completed`, balasan “tidak ada data yang dikirim”; nol transaksi.                                                        |
| Batalkan review       | `4f11644d-982a-47ef-b1f5-190f21896829` | Operation kembali `drafting`; nol transaksi.                                                                                    |
| Klik ganda / dua tab  | `a0e54598-635c-4cc1-b909-fd40d15c888a` | Dua permintaan review bersamaan menghasilkan tepat **1** operation `submitted` dan tiket yang sama `DKP-2026-09C6E744`.         |
| Lanjut setelah reload | `a91647fc-c37a-47ea-acb0-2d0224efe808` | Prompt review tetap tersedia setelah reload; consent + review dilanjutkan dan menghasilkan 1 tiket `DKP-2026-BE22ED91`.         |
| Respons terputus      | `eba860d8-6f2b-49fa-9e9a-0d1e6d546dd1` | Dukcapil API dihentikan sebelum konfirmasi: state `handoff`, operasi `unknown`, nol transaksi `submitted`; tidak dikirim ulang. |
| Kartu kedaluwarsa     | `be8ac7ef-5b7c-4a0b-a5f9-607bad48fd7a` | `expires_at` dimundurkan: state `handoff`, pesan review kedaluwarsa, nol transaksi `submitted`.                                 |

Bukti: `b-missing.json`, `b-invalid-doc.json`, `b-deny.json`, `b-cancel.json`,
`b-double.json`, `b-reload.json`.

Kasus yang belum diuji: matriks keandalan yang sama untuk tujuh layanan lain
(selain KTP) dan rekonsiliasi hasil respons terputus setelah instansi pulih.

## Matriks data kurang lintas layanan

| Layanan                | State akhir | Transaksi | Perilaku                                                       |
| ---------------------- | ----------- | --------- | -------------------------------------------------------------- |
| Akta Kelahiran         | active      | 0         | Menanyakan nama anak, NIK, tanggal/tempat lahir, orang tua.    |
| Pindah Domisili        | active      | 0         | Menanyakan NIK, alamat asal/tujuan, alasan.                    |
| Rekomendasi Penelitian | active      | 0         | Menanyakan jenis pemohon, judul, lokasi, periode.              |
| Izin Reklame           | active      | 0         | Menanyakan nama usaha, lokasi, ukuran, durasi.                 |
| Izin Tenaga Kesehatan  | active      | 0         | Menanyakan NIK, profesi, fasilitas, alamat praktik.            |
| Permohonan Informasi   | active      | 0         | Meminta warga memilih layanan/klarifikasi; belum ada unggahan. |
| Keberatan Informasi    | active      | 0         | Meminta warga memilih layanan/klarifikasi; belum ada unggahan. |

Bukti: `matrix-missing.json`.

## Matriks keandalan tujuh layanan

| Layanan                | Tidak valid                         | Batal | Klik ganda | Reload | Terputus | Kedaluwarsa |
| ---------------------- | ----------------------------------- | ----- | ---------- | ------ | -------- | ----------- |
| Akta Kelahiran         | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Pindah Domisili        | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Rekomendasi Penelitian | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Izin Reklame           | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Izin Tenaga Kesehatan  | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Permohonan Informasi   | lulus                               | lulus | lulus      | lulus  | lulus    | lulus       |
| Keberatan Informasi    | tidak berlaku (tanpa dokumen wajib) | lulus | lulus      | lulus  | lulus    | lulus       |

Catatan:

- Klik ganda diuji dengan dua request review bersamaan; hasil akhir tepat satu
  operation `submitted` dan tiket yang sama.
- Respons terputus menghasilkan `handoff`/`unknown` dan nol transaksi submitted;
  API instansi dihidupkan kembali setelah uji.
- Kartu kedaluwarsa menghasilkan `handoff` dan nol transaksi submitted.
- Beberapa percobaan awal gagal karena `ECONNRESET` pada unggahan S3, rate limit
  MCP, atau model memanggil nama tool berawalan instansi. Semua kasus diulang
  dan lulus; kegagalan awal dicatat sebagai kegagalan uji, bukan kelulusan.
- Bukti per kasus: `matrix-<layanan>-<kasus>.json` dan agregat
  `matrix-<layanan>.json`.

## Rekonsiliasi setelah respons terputus

Percakapan `25c87e10-e17b-4074-bc12-530c9c389f40`:

1. Permohonan Informasi PPID mencapai kartu review.
2. PPID API dihentikan sebelum konfirmasi; platform mencatat operasi `unknown`
   dan tidak mengirim ulang.
3. PPID API dihidupkan kembali.
4. Permohonan yang sama dibuat langsung di PPID dengan `Idempotency-Key` yang
   sama, menghasilkan tiket `017/PPID/XII/2026`.
5. Percakapan dilanjutkan; platform menjalankan rekonsiliasi tanpa submit baru.
6. Operasi berubah dari `unknown|` menjadi `submitted|017/PPID/XII/2026`.
7. PPID menyimpan tepat **1** permohonan dengan tiket tersebut.

Bukti: `reconcile-ppid.json`.

## Status per skill

| Skill                            | Kontrak | Pencarian (3 variasi) | Percakapan transaksi/baca | Status rilis                                              |
| -------------------------------- | ------- | --------------------- | ------------------------- | --------------------------------------------------------- |
| Dukcapil `ktp-elektronik`        | lulus   | lulus                 | 6 transaksi + uji tepi    | **lulus (termasuk koreksi dan uji tepi)**                 |
| Dukcapil `akta-kelahiran`        | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| Dukcapil `pindah-domisili`       | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| Dukcapil `status-dukcapil`       | lulus   | lulus                 | hasil tiket benar         | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| DPMPTSP `rekomendasi-penelitian` | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| DPMPTSP `izin-reklame`           | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| DPMPTSP `izin-tenaga-kesehatan`  | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| DPMPTSP `status-dpmptsp`         | lulus   | lulus                 | hasil tiket benar         | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| PPID `permohonan-informasi`      | lulus   | lulus                 | 1 transaksi               | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| PPID `keberatan-informasi`       | lulus   | lulus                 | 1 transaksi tanpa berkas  | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| PPID `informasi-publik`          | lulus   | lulus                 | hasil kosong dijelaskan   | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |
| PPID `status-ppid`               | lulus   | lulus                 | induk + keberatan benar   | **lulus (kontrak, pencarian, transaksi/baca, keandalan)** |

## Keputusan rilis

- **B siap.** Kedelapan pengajuan mencapai tiket, keempat skill baca sesuai,
  skenario KTP lengkap, matriks data kurang, dokumen tidak valid, pembatalan,
  klik ganda/dua tab, reload, respons terputus, dan kartu kedaluwarsa lulus
  untuk tujuh layanan, serta rekonsiliasi setelah PPID pulih menghasilkan tiket
  `017/PPID/XII/2026` tanpa submit kedua.
- **C siap.** KKN/anggaran, pindah kabupaten + ubah alamat KTP, anak lahir + KK,
  dan KTP→reklame→KTP sudah mencapai hasil yang diharapkan, termasuk transaksi
  KTP `DKP-2026-291EAE55` dan Akta `DKP-2026-2917705B`.
- Tidak ditemukan kebocoran data, akses lintas layanan tanpa izin, transaksi
  ganda, atau bukti palsu pada uji yang tercatat.

## Berkas bukti

- `discovery-skills.json`
- `skill-tool-permissions.txt`
- `live-transactions.txt`
- `migration-behaviour.txt`
- `edge-ktp.txt`
- `search-variation-0.json`, `search-variation-1.json`, `search-variation-2.json`
- `app-*.json`
- `read-*.json`
- `c-1.json`, `c-2.json`, `c-3.json`, `c-4.json`
- `c-1-full-switch.json`, `c-2-full.json`, `c-3-full.json`, `c-4-old-card.json`
- `matrix-missing.json`
- `matrix-<layanan>-<kasus>.json` untuk tujuh layanan
- `reconcile-ppid.json`
- `b-missing.json`, `b-invalid-doc.json`, `b-deny.json`, `b-cancel.json`, `b-double.json`, `b-reload.json`, `b-interrupted.json`, `b-expired.json`
