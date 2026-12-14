# Verifikasi seri i - 14 Desember 2026

## Akar kegagalan seri h

Pada [Q08 pertama seri h](../series-h/controlled-evaluable.json), pernyataan tentang menu menyitir [2][3], instruksi memilih lampiran dan menekan tombol menyitir [3], lalu penyangkalan tentang penerbitan tiket menyitir [3]. Pemisah kalimat lama tidak memotong teks pada tanda titik yang diikuti penanda sitasi. Jendela 60 karakter sebelum dan 20 sesudah frasa mencapai kata "tidak" di pernyataan berikutnya. Bukti P2 sudah sampai ke jawaban. Kesalahan terjadi saat penilaian.

Evaluator v3 mempertahankan batas kandidat lama. Di dalam kandidat itu, setiap unsur wajib harus ditemukan sebagai kata utuh dalam pernyataan yang menyitir sumber yang diminta. Negasi pada pernyataan yang memuat unsur wajib menggagalkan kandidat. Frasa lain seperti "menu pengunduhan" tidak membuktikan tindakan "Unduh". Revisi hilang, pola terlarang dan sitasi pada kontrol kosong juga menggagalkan penilaian. Daftar fakta dan sumber wajib tetap sama. Tes negasi lama mengganti teks yang tidak ada pada contoh negatif. Tes sekarang berangkat dari contoh positif dan benar-benar mengubah instruksinya menjadi larangan.

Evaluasi ulang seri h menghasilkan 12/12 terkendali dan 36/36 penuh. Skor asli v2 tetap tersimpan di seri h. Hasil ulang dapat diperiksa dengan mengganti direktori masukan pada perintah di bawah.

## Identitas dan lingkungan

Kode produksi berada pada `8c5a793`, evaluator dan runner pada `4fcb4e1`. [Manifest](build-manifest.json) memuat SHA-256 masukan dan artefak. API dan worker dijalankan dari hasil `nest build` yang sama. Harness mengimpor kode sumber pada revisi tersebut. Hanya harness yang memasok pemilih rute terkendali. API warga memakai B+D adaptif dengan batas tiga putaran, lima space dan 16 panggilan. Label historis `federated_multihop` masih dipakai untuk pencatatan.

[Percobaan awal](preflight.json) mencatat kegagalan sebelum konfigurasi final. Koneksi MinerU dan direktori masukan adapter diperbaiki, pekerjaan indeks dan publikasi diulang, lalu uji publikasi kontrol dijalankan bergantian dengan pemuatan pilot. Image dasar server sendiri belum menyertakan operasi pengetahuan yang dibutuhkan. Tiga percobaan lima sumber, tiga uji awal API dan panggilan pertama harness gagal pada konfigurasi itu. Untuk sesi final, kontainer uji memakai 18 berkas Python dari `systems/ai-plane/app` di atas image dasar. SHA-256 semua berkas itu dan `models.lock.json` cocok di dalam kontainer. Indeks pilot dipertahankan. Kontrol kosong dan [uji publikasi](publication.json) diulang pada database kontrol tersendiri. [Manifest pemuatan](ingest.json) memeriksa X1 terbatas dan X2 belum terbit.

Image dasar saja tidak memadai untuk rilis. Paket adapter harus menyertakan kode yang diverifikasi. Tidak ada deployment produksi. Untuk pemulihan, kembalikan artefak API, worker, dan adapter stabil beserta konfigurasi yang cocok, pertahankan pointer indeks aktif, lalu periksa kesehatan dan kueri kontrol.

## Pemeriksaan lokal

[Typecheck](typecheck.txt), [lint](lint.txt), [build](build.txt), [130 tes unit](test.txt), [11 tes evaluator](evaluator.txt) serta [empat tes integrasi akses dan lease](integration.txt) lulus. Integrasi lain dan uji beban baru tidak dijalankan dalam seri ini.


## Hasil gerbang final

| Gerbang | Bukti |
| --- | --- |
| [Kontrol kosong](empty-summary.json) | 12/12 tanpa sitasi, kebocoran atau error. |
| [Uji awal API](evaluations-smoke.json) | Q01, Q08 dan Q10 lulus 3/3. |
| [Harness](controlled-release.json) | Q01-Q03 satu panggilan per kasus. Q05 tiga panggilan, Q07 dua dan Q08 tiga pada setiap ulangan. Semua berhenti dengan `evidence_enough`. |
| [Penilaian harness](evaluations-controlled.json) | 12/12. Ketiga Q08 menemukan M2, D2 lalu P2. ID bukti M2 memicu putaran kedua, D2 memicu putaran ketiga. Semua bukti itu masuk konteks dan disitir. Q07 tidak mengakses Platform. |
| [Lima sumber](five-source.json) | 3/3 di API dan 3/3 di harness. Harness memakai lima panggilan dalam satu putaran tanpa perencana. |
| [Percakapan](full-results.json) dan [evaluasi](evaluation-full.json) | 36/36. Satu jawaban per giliran dengan teks dan sitasi yang sama setelah dimuat ulang. Nol error, pelanggaran isolasi, sitasi asing, atau revisi salah. |
| [Tinjauan manusia](review.md) | Pada 14 Desember 2026 pengguna mengonfirmasi bahwa semua klaim didukung setelah meninjau 12 jawaban bertanda. |

Q05 mencakup D1, M1 dan P1 di ketiga ulangan tanpa menjadikan pembaruan alamat sebagai prasyarat reguler. Q09 menyatakan biaya belum ditemukan pada ketiga ulangan. Q10 dan Q11 tidak menyitir sumber. Q12 menjaga draf tetap tertutup. [Penilaian per klaim](evaluations-full.json)

| Metrik | Seri h | Seri i |
| --- | ---: | ---: |
| Harness menurut evaluator masing-masing | 11/12 | 12/12 |
| Q08 terkendali | 2/3 | 3/3 |
| Percakapan penuh | 36/36 | 36/36 |
| p50 | 3,31 dtk | 2,08 dtk |
| p95 | 5,64 dtk | 18,75 dtk |
| Panggilan retrieval pada 30 giliran dengan diagnostik | 69 | 69 |

Persentil memakai peringkat terdekat atas 36 giliran. Enam waktu terlama seri i seluruhnya terjadi pada ulangan pertama, dipimpin Q09 (33.489 ms) dan Q12 (18.745 ms). Penyebab kenaikan p95 belum terisolasi. Ini risiko latensi yang perlu dipantau. [Diagnostik seri i](full-diagnostics.json) dan [seri h](../series-h/full-diagnostics.json) tidak mencatat kegagalan dependensi, rerank, atau fallback ekstraktif pada 30 giliran itu.

Runner mencatat HEAD `fb97065` ketika menulis metadata seri penuh. Perubahan sejak `4fcb4e1` hanya menyangkut arsip dan dokumentasi. Seluruh 102 artefak JavaScript identik dengan seri h. Parameter konfigurasi bernilai null di metadata runner menandakan penggunaan nilai bawaan. Nilai efektif tercatat dalam manifest dan jejak harness. PostgreSQL indeks menerima koneksi melalui `pg_isready`, dan pemeriksaan kesehatan adapter berhasil.

## Reproduksi dari root repositori

Pemeriksaan berikut membaca ulang jawaban, jejak pemicu, sitasi dan matriks pengulangan secara offline. Gunakan direktori keluaran baru untuk setiap evaluasi ulang.

```powershell
$a = "docs/evidence/knowledge/pilot-2026-12-14-bplusd-q08/series-i"
node "$a/audit.mjs"
$out = ".data/replay-" + [guid]::NewGuid()
foreach ($s in "controlled-evaluable.json=controlled", "full-results.json=full") {
  node scripts/knowledge-evaluate.mjs --run-dir $a --fixtures "$a/controlled-fixtures.json" --series $s --out $out
}
```

## Penutupan dan keputusan

- **Kode siap.** Setelah verifikasi, revisi `7e6e02b` hanya memperbaiki satu komentar. [Build ulang](rebuild.json) menghasilkan 102 berkas JavaScript dengan SHA-256 identik terhadap manifest pengujian. Typecheck, lint dan seluruh tes unit kembali lulus. [Log pemeriksaan ulang](recheck.txt)
- **Lingkungan ditutup.** [Simulasi dan pemeriksaan akhir](cleanup.json) menunjukkan 10 publikasi pilot dibatalkan, nol dokumen aktif, izin baca uji, pekerjaan dan lease. Semua 24 objek yang ditelusuri ke sumber uji dihapus. Pada indeks khusus tersisa 78 entri cache dan 34 graf sebelum volume database khusus dihapus. Seluruh volume sesi sudah dilepas. Pemeriksaan 41 kunci workspace pada indeks bersama menemukan nol residu. Dua API, dua worker, satu tunnel, tiga kontainer, tiga volume dan satu jaringan khusus sudah dilepas. Tidak ada listener uji atau target aktif. Sembilan layanan utama sehat. Kueri kontrol melalui `queryStream()` menghasilkan enam referensi dengan sidik jari identik sebelum dan sesudah pembersihan.
- **Siap rilis** untuk kombinasi API, worker dan kode adapter yang diuji. Peninjau manusia mengonfirmasi dukungan semua klaim bertanda. Risiko yang perlu dipantau adalah p95 pada ulangan pertama dan kecocokan versi adapter. Tidak ada deployment produksi.

[Checksum arsip](SHA256SUMS) menggunakan SHA-256 atas isi berkas dengan akhir baris LF.
