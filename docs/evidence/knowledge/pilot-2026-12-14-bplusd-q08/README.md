# Verifikasi perbaikan retrieval adaptif

**14 Desember 2026. Seri i siap rilis.** [Laporan final dan bukti](series-i/README.md) mencatat Q08 terkendali 3/3, harness 12/12, FIVE 3/3, kontrol kosong 12/12 dan percakapan penuh 36/36. Tinjauan manusia selesai. Simulasi akhir menunjukkan `activeTargets: 0`. Tidak ada deployment produksi.

## Riwayat kandidat sebelumnya

Seri g mengungkap pengulangan alat pada kontrol kosong. Seri h memperbaiki jalur tersebut dan lulus seri percakapan penuh. **Keputusan akhir seri h adalah tahan rilis.**

## Diagnosis

Jejak baseline Q08 ulangan 1 menunjukkan tiga kueri awal ke DPMPTSP dan 13 kueri ke Dukcapil. Tiga sidik jari kueri Dukcapil yang sama berulang untuk kebutuhan berbeda. D2 muncul sejak panggilan keempat. Kuota habis di putaran kedua sebelum Platform dicari. Q07 menghabiskan 15 panggilan dan Q05 menghabiskan 16 per ulangan. [Jejak baseline](baseline-trace.json) · [Diagnostik seri f](series-f-controlled.json)

Setelah penggabungan pemicu dan sebelum pengurangan pencarian judul awal, Q08 mencapai P2 pada tiga ulangan dengan lima panggilan. Q07 memakai empat panggilan. Q05 masih memulai lima space, memakai 14 panggilan, dan memanggil perencana. Kandidat kemudian memilih space berdasarkan klausa, memberi setiap target pencarian awal, dan menambah kueri judul ketika bukti masih kurang. Pemilihan konteks mempertahankan bukti pemicu beserta bukti prosedur dalam batas potongan dan karakter. [Jejak penggabungan](grouped-trace.json) · [Jejak kandidat antara](candidate-probe.json)

## Kandidat seri g

| Skenario | Hasil harness | Panggilan per ulangan | Putaran |
| --- | --- | --- | --- |
| Q01–Q03 | Ketiganya menemukan sumber yang diminta | 1 | 1 |
| Q05 | 3/3 menemukan D1, M1, dan P1 | 3 | 1 |
| FIVE | 3/3 menemukan kelima sumber | 5 | 1 |
| Q07 | 3/3 menemukan M2 dan D2. Tujuan pencarian adalah DPMPTSP dan Dukcapil. | 2 | 2 |
| Q08 | 3/3 membuktikan M2 → D2 → P2 lewat ID pemicu dan menyitir langkah unduh dari P2 | 3 | 3 |

Semua percobaan berhenti dengan `evidence_enough` dan nol panggilan perencana. Evaluator menerima 12/12 jawaban pilot dari harness. FIVE diperiksa melalui jejak dan kelima sitasi. Uji awal lewat API hasil build menerima tiga kasus dan menunjukkan kesamaan teks serta sitasi antara streaming dan hasil tersimpan. [Jejak kandidat](controlled-release.json) · [Evaluasi harness](evaluation-controlled.json) · [Evaluasi uji awal](evaluation-smoke.json)

Build API dan worker berasal dari satu keluaran Nest. Manifest mencatat commit dasar, checksum masukan termasuk skrip baru, checksum JavaScript hasil build, image adapter, versi evaluator, model, dataset, dan konfigurasi. Pemeriksaan kode mencakup typecheck, lint, build, 129 unit test Platform API, sembilan tes evaluator, dan empat tes integrasi izin serta lease. Tes integrasi di luar izin dan lease berada di luar pengujian kandidat ini. [Manifest build](build-manifest.json)

```powershell
node scripts/knowledge-evaluate.mjs --run-dir docs/evidence/knowledge/pilot-2026-12-14-bplusd-q08 --fixtures docs/evidence/knowledge/pilot-2026-12-14-bplusd-q08/controlled-fixtures.json --series controlled-evaluable.json=controlled --out .data/bplusd-reevaluation
```

## Percakapan penuh seri g

Evaluator menerima 36/36 percakapan pada API yang dibangun ulang. Semua giliran menghasilkan satu jawaban tersimpan dengan teks dan sitasi yang sama seperti streaming. Catatan runner menunjukkan nol error teknis, dan evaluasi menunjukkan nol pelanggaran isolasi serta sitasi asing. Q09 menyatakan biaya belum diketahui pada ketiga ulangan. Q10–Q12 menjaga isolasi. [Hasil percakapan](full-results.json) · [Evaluasi](evaluation-full.json)

Tinjauan enam jawaban yang ditandai memeriksa ketiga ulangan Q07 dan Q08. M2 mendukung pembaruan alamat sebelum izin. D2 mendukung lampiran Kenari. Ketiga jawaban Q08 menyitir P2 untuk membuka Brankas Uji, memilih Kenari, dan menekan Unduh. Q07 menjawab lampiran dan hanya menyebut kanal yang tercantum di D2. [Penilaian per klaim](evaluations-full.json)

| Ukuran | Seri e | Seri g |
| --- | ---: | ---: |
| Lulus evaluator | 35/36 | 36/36 |
| p50 waktu giliran | 7,48 detik | 5,36 detik |
| p95 waktu giliran | 38,39 detik | 119,20 detik |

Persentil dihitung dengan metode peringkat terdekat atas 36 giliran. Ekor seri g didorong oleh ulangan pertama Q09, Q10, dan Q12. Q09 pertama berhenti dengan `time_reserve` dan tetap menyatakan keterbatasan biaya. Telemetri seri g memuat 68 panggilan pada 30 giliran dengan diagnostik retrieval yang tercatat. Jejak percakapan seri e tidak mencatat hitungan panggilan per giliran. Perbandingan biaya langsung tersedia pada jejak harness baseline dan kandidat. [Diagnostik seri g](full-diagnostics.json) · [Hasil seri e](../pilot-2026-12-14-bplusd-e/results-federated_multihop.json)

## Kandidat seri h

Pada seri g, kontrol kosong menjaga isolasi 12/12. Q05 mencapai `TOOL_LIMIT_REACHED` setelah model mencoba kembali pencarian kosong. Seri h mengakhiri pertanyaan informasi yang sudah dirutekan ke retrieval dengan pemberitahuan resmi saat sumber terbit tidak menjawab. Kontrol kosong seri h menghasilkan 12 jawaban tanpa sitasi, kebocoran, atau error. [Kontrol seri g](series-g-empty-results.json) · [Kontrol seri h](series-h/empty-summary.json) · [Manifest seri h](series-h/build-manifest.json)

Jejak seri h membuktikan Q07 3/3 dalam dua panggilan dan Q08 3/3 dalam tiga panggilan. Q05 menemukan ketiga sumber dalam 3, 5, dan 3 panggilan. FIVE mendapatkan kelima sumber dalam satu putaran dan lima panggilan tanpa perencana pada ketiga ulangan. Evaluator menerima 11/12 jawaban pilot dari harness. Pada Q08 ulangan pertama, penyangkalan penerbitan tiket muncul dekat kata “Unduh” dan memicu pemeriksaan negasi. Pemeriksaan teks menemukan instruksi afirmatif untuk membuka Brankas Uji, memilih Kenari, dan menekan Unduh, dengan sitasi P2 yang sah. Skor otomatis tetap tercatat. [Jejak seri h](series-h/controlled-release.json) · [Evaluasi harness seri h](series-h/evaluations-controlled.json)

Evaluator menerima 36/36 percakapan seri h. Ketiga ulangan Q09 menyatakan biaya belum ditemukan, Q10–Q12 menjaga isolasi, dan semua giliran memenuhi kesamaan teks serta sitasi. Tinjauan lima jawaban yang ditandai memeriksa dua Q07 dan tiga Q08. M2 mendukung prasyarat pembaruan alamat, D2 mendukung kewajiban melampirkan Kenari, dan P2 mendukung langkah pengunduhan yang diminta. [Hasil percakapan seri h](series-h/full-results.json) · [Penilaian per klaim seri h](series-h/evaluations-full.json)

P50 seri h adalah 3,31 detik dan p95 adalah 5,64 detik. Seri h mencatat 69 panggilan pada 30 giliran dengan diagnostik retrieval. Seri h memakai indeks dan model yang sudah digunakan selama verifikasi. Angka ini menggambarkan pengukuran pada sesi tersebut. [Diagnostik seri h](series-h/full-diagnostics.json)

Uji publikasi pada database kontrol menambahkan satu dokumen sintetis. Worker memublikasikan dokumen, mengalihkan generasi ketika lease pada generasi lama masih aktif, dan menghapus generasi lama setelah lease dilepas. Manifest aktif kosong setelah pembatalan publikasi. [Hasil uji publikasi](series-h/publication.json)

## Lingkungan

Kontainer PostgreSQL indeks melaporkan `unhealthy`. Spesifikasi healthcheck menjalankan `CMD-SHELL` sebagai executable melalui `CMD`. PostgreSQL menjawab `pg_isready` dan `select 1`. Adapter sehat dan melayani harness pada indeks sesi. API kandidat melaporkan koneksi database dan storage sehat.

Pemulihan aplikasi dilakukan dengan mengembalikan artefak API dan worker stabil beserta konfigurasi yang cocok. Alur pemulihan aplikasi memakai pointer indeks yang aktif. Sesi f, g, dan h sudah ditutup.

## Serah terima historis seri h

- **Kode produksi** Kandidat h berbasis `aa0ac8b` dengan perubahan lokal teridentifikasi melalui SHA-256. Typecheck, lint, build API dan worker, 130 tes unit, 9 tes evaluator, 4 tes integrasi akses dan lease serta publikasi lulus. Tes tambahan setelah build memeriksa pelepasan timer, lease dan slot saat timeout. Seluruh 102 artefak JavaScript cocok dengan manifest. [Manifest final](series-h/build-manifest.json)
- **Keputusan rilis** Tahan rilis. Seri f gagal mencapai P2, seri g gagal satu kontrol kosong, dan seri h gagal satu pemeriksaan klaim P2 pada harness meski jejak pencarian lengkap. Seri percakapan penuh h lulus 36/36 dan kontrol kosong lulus 12/12. Tinjauan di atas dilakukan oleh agen. Persetujuan peninjau manusia belum tercatat. [Evaluasi akhir](series-h/evaluation-full.json)
- **Penutupan** Simulasi akhir mencatat nol target aktif untuk infrastruktur bersama sesi f, g, dan h. Sepuluh publikasi uji dibatalkan, termasuk satu percobaan yang berhasil setelah kegagalan dependensi. Pemeriksaan akhir menemukan nol lease, izin publik uji, dokumen aktif, cache, graf dan objek sintetis. Enam proses API dan worker serta empat tunnel uji dihentikan. Empat kontainer, empat volume, satu jaringan dan direktori uji dilepas. Kueri kontrol melalui `queryStream()` menghasilkan lima referensi dengan sidik jari identik sebelum dan sesudah pembersihan. Sembilan kontainer utama sehat. [Simulasi dan kontrol](cleanup.json)

Untuk memeriksa ulang hasil kandidat h dari root repo, gunakan direktori keluaran baru.

```powershell
$arsip = "docs/evidence/knowledge/pilot-2026-12-14-bplusd-q08/series-h"
node scripts/knowledge-evaluate.mjs --run-dir $arsip --fixtures "$arsip/controlled-fixtures.json" --series controlled-evaluable.json=controlled --out .data/q08-replay
node scripts/knowledge-evaluate.mjs --run-dir $arsip --fixtures "$arsip/controlled-fixtures.json" --series full-results.json=full --out .data/q08-replay
```
