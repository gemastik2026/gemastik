# Rencana perbaikan CI main

**Target selesai** ketika `Main validation` pada SHA terbaru `main` sukses, termasuk seluruh pemindaian, integrasi PostgreSQL AI, `security / security-validation` dan `release-validation`. Status per 23 Desember 2026 masih **gagal**.

## Keputusan yang disepakati

| Pemindai              | Pilihan                                     | Syarat lulus                                                                                                                                                              |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gitleaks              | C · Tanpa pengecualian                      | Nol kecocokan di seluruh riwayat yang dipindai, termasuk salah deteksi dan kredensial yang sudah dicabut.                                                                 |
| Semgrep               | B · Semua aturan memblokir                  | Nol temuan dari seluruh aturan yang dipakai workflow, termasuk gaya kode dan internasionalisasi.                                                                          |
| Image Docker          | Rilis stabil upstream terbaru               | Pakai image resmi atau terbitan pengelola proyek. Pertahankan hanya perubahan yang diperlukan oleh aplikasi, keamanan runtime dan kompatibilitas data. Kerentanan bawaan dari image upstream terbaru tidak memblokir. |
| Kerentanan dependensi | Otomatis berdasarkan ketersediaan perbaikan | Semua severity dipindai. Jika tidak ada rilis perbaikan yang diketahui, laporkan tanpa memblokir. Jika tersedia perbaikan atau status tidak dapat diverifikasi, CI gagal. |
| Deprecation           | Selalu memblokir                            | Paket deprecated, diagnostik deprecation di langkah ketat dan OS image yang terdeteksi habis dukungan tetap menggagalkan CI.                                              |

**Revisi 25 Desember 2026.** Gunakan rilis stabil upstream terbaru, bukan Dockerfile yang dipelihara khusus untuk menghilangkan temuan pemindai. Kebijakan otomatis ini menggantikan persetujuan per CVE, daftar pengecualian manual dan masa berlaku. **Revisi lanjutan 25 Desember 2026:** kerentanan yang sudah bawaan dari rilis stabil upstream terbaru pada pemindaian image Docker dilaporkan sebagai nonblokir (termasuk yang memiliki `FixedVersion`), asalkan tag/digest image dasar diverifikasi merupakan rilis stabil upstream terbaru dan bukan berasal dari dependensi/paket tambahan yang dipasang sendiri oleh Dockerfile aplikasi dengan perbaikan yang tersedia. Kerentanan dependensi aplikasi tanpa versi perbaikan tetap dilaporkan tetapi tidak memblokir; kerentanan dependensi aplikasi dengan perbaikan dan seluruh deprecation tetap memblokir. Rahasia, salah konfigurasi, kegagalan alat dan laporan rusak juga tetap memblokir (artefak bawaan vendor upstream yang tidak dapat diubah dicatat dan diverifikasi berasal dari base image, bukan disembunyikan). Pilihan Gitleaks dan Semgrep tetap berlaku.

### Titik lanjut dari handoff

- Branch lokal `fix/ci-main` sudah berisi perubahan hingga `a8d96191`. Gunakan hasil pemindaian dan simulasi sebelumnya sebagai pembanding. Ulangi verifikasi pada SHA final. Persetujuan rewrite tercatat di handoff. Pertahankan cadangan di `ai-server:/tmp/ci-main-history`, cocokkan ref aktual dengan proposal dan tangani 24 ref PR yang dikelola GitHub secara terpisah.
- Perubahan Dockerfile, model lock dan tes profil dari agen sebelumnya masih berupa draf lokal. Laporan build dengan tag `test` belum menjadi bukti kelulusan image final. Jangan gunakan tag persetujuan untuk SHA lama. Draf yang meng-upgrade massal OS, menghapus paket bawaan atau mempin paket transitive hanya untuk mengubah hasil scan harus dibuang, bukan dirawat. Tag dan digest wajib diperiksa ulang terhadap rilis stabil upstream terbaru pada kandidat final.
- Audit lokal menemukan `eslint@9.39.5` deprecated. Selesaikan migrasi ESLint beserta kompatibilitas plugin React, import, JSX a11y dan konfigurasi Next. Perbarui versi alat yang diverifikasi, lock dan tes kebijakan secara serempak. Jalankan instalasi bersih dengan peer dependency ketat dan lint seluruh workspace. Jangan memakai `--legacy-peer-deps` atau menyembunyikan peringatan.

## Diagnosis dari GitHub Actions

[Run push 51301520997](https://github.com/gemastik2026/gemastik/actions/runs/51301520997) pada `7f2690c1c87449a5a0941758e8c3dcfda09f4d5f` mencatat 24 job sukses dan 17 gagal. Ada 15 kegagalan langsung dan dua kegagalan akibat dependensi. Seluruh build dan inspeksi image sukses. Lint, tes unit, `integration-tests`, `ai-plane` dan `policy` juga sukses.

| Pemeriksaan                                                                                                                                                                                                            | Bukti                                                                                                                                                                                                                                                        | Dampak                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [Gitleaks](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158477677895)                                                                                                                         | 1.827 temuan dari 234 commit. Log hanya memuat jumlah.                                                                                                                                                                                                       | Belum diketahui berapa yang merupakan kredensial nyata atau duplikat.               |
| [CodeQL JS/TS](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158477677713)                                                                                                                     | Analisis sukses, validator SARIF menolak 44 hasil dari enam aturan.                                                                                                                                                                                          | Lima lokasi di API platform dan 39 di `scripts/`.                                   |
| [Semgrep](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158477677833)                                                                                                                          | 1.139 temuan memblokir dari 834 aturan pada 915 target.                                                                                                                                                                                                      | Ada aturan keamanan, kebenaran kode, dan praktik React termasuk internasionalisasi. |
| Trivy image                                                                                                                                                                                                            | 10 target standar, satu [PostgreSQL AI](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158477924406) dan satu [MinerU](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158477924407) gagal di tahap pemindaian. | Langkah integrasi database AI setelah Trivy berstatus `skipped`.                    |
| [security-validation](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158480076073) dan [release-validation](https://github.com/gemastik2026/gemastik/actions/runs/51301520997/job/158491048283) | Keduanya mensyaratkan sukses dari job pendahulu.                                                                                                                                                                                                             | Pertahankan kedua pemeriksaan akhir.                                                |

[Run hijau sebelumnya](https://github.com/gemastik2026/gemastik/actions/runs/50827930418) pada `44ccf0e3` belum menjalankan workflow keamanan dan tahap Trivy image yang kini diwajibkan. Pada `main`, `BASE_SHA` kosong sehingga Gitleaks membaca seluruh riwayat yang tersedia dan Semgrep memindai tanpa baseline PR. PR hijau saja belum cukup.

## 1. Amankan dan klasifikasikan temuan terlebih dahulu

- [ ] Reproduksi pada checkout Linux bersih dengan riwayat penuh. Catat SHA, versi pemindai, revisi aturan, digest image dan waktu basis data Trivy. Gunakan konfigurasi di [security.yml](../.github/workflows/security.yml) dan [main.yml](../.github/workflows/main.yml). Simpan laporan mentah di lokasi privat di luar repo.
- [ ] Jalankan ulang [Gitleaks](../.github/ci/gitleaks.sh) v8.30.1 dengan opsi yang sama dan tambahkan keluaran JSON lokal tersensor. Kelompokkan berdasarkan aturan, commit, path dan fingerprint. Bedakan temuan yang masih ada di HEAD, yang hanya ada di riwayat, dan positif palsu. Jangan salin nilai rahasia ke issue atau log.
- [ ] Untuk kredensial nyata, minta pemilik mencabut atau merotasinya segera, perbarui konfigurasi layanan dan verifikasi kredensial lama tidak berlaku. Hapus nilai dari sumber aktif. Tinjau juga contoh konfigurasi dan aset WebUI LightRAG yang ditandai Trivy.
- [ ] Perbaiki juga salah deteksi di sumbernya. Gunakan nilai contoh yang jelas dan aman atau buat data uji saat tes berjalan. Pastikan perubahan tetap menguji perilaku semula. Pertahankan aturan bawaan, daftar abaikan kosong, `--ignore-gitleaks-allow`, `--redact=100` dan cakupan `--diff-merges=first-parent --all` di main. Tidak ada pengecualian fingerprint, path, commit atau baseline.

### Pembersihan riwayat tanpa pengecualian

1. [ ] Inventarisasi seluruh branch, tag, ref PR yang tersedia dan commit terdampak. Siapkan cadangan terenkripsi dengan akses terbatas di luar repo dan uji pemulihannya secara terisolasi. Catat SHA tiap ref sebelum perubahan.
2. [ ] Simulasikan penggantian terarah di salinan mirror terisolasi. Bersihkan semua revisi terdampak sambil mempertahankan isi lain dan cakupan tes. Catat pemetaan SHA lama ke baru, periksa perbedaan isi setiap ujung branch dan verifikasi integritas Git. Pindai seluruh ref hasil simulasi dengan konfigurasi CI sampai nol temuan. Laporkan ref yang tidak dapat diubah kepada pengelola repo atau penyedia hosting bila masih memuat data terdampak.
3. [ ] Cocokkan daftar ref dan prosedur pemulihan dengan proposal yang disetujui. Jika cakupan berubah, tinjau perubahan bersama pemilik repo. Koordinasikan jeda penulisan, cocokkan ulang SHA remote, ulangi simulasi bila ada perubahan dan perbarui hanya ref yang disetujui. Jangan memindahkan persetujuan lama ke SHA baru. Minta peninjauan ulang untuk kandidat yang berubah.
4. [ ] Sinkronkan clone dan PR agar riwayat lama tidak masuk kembali. Verifikasi dari clone baru dengan seluruh branch dan tag, lalu ulangi di GitHub Actions dengan `BASE_SHA` kosong. Catat jumlah commit, ref dan hasil nol temuan. Jika ada kecocokan tersisa atau operasi yang diperlukan belum disetujui, rilis tetap terblokir.

## 2. Perbaiki kode dan aturan yang terpicu

- [ ] Ambil pasangan aturan dan lokasi dari setiap hasil SARIF. Log validator mencetak dua daftar terpisah. Mulai dari `systems/platform/api/src/` di `skills/skill-md.ts:28`, `conversations/conversations.controller.ts:117`, `knowledge/knowledge.service.ts:404,460` dan `skills/skills.service.ts:211`. Periksa kompleksitas regex, tipe parameter serta batas akses berkas dan HTTP. Tambahkan uji regresi untuk masukan panjang, parameter salah tipe dan akses yang ditolak.
- [ ] Periksa 39 lokasi skrip, terutama `scripts/acceptance-*.mjs`, `knowledge-benchmark.mjs`, `ci/open-pr.mjs` dan `test-ppid-compose.mjs`. Gunakan direktori sementara privat dan log terstruktur sesuai temuan. Uji pembersihan saat gagal dan penanganan karakter kontrol. Jalankan kembali CodeQL `security-and-quality` dan validator [validate-codeql.mjs](../scripts/ci/validate-codeql.mjs) hingga eksekusi sukses dengan nol hasil.

### Semgrep dengan semua aturan aktif

- [ ] Buat inventaris JSON Semgrep 1.190.0 tanpa `BASE_SHA` menggunakan revisi aturan di workflow untuk `javascript`, `typescript`, `python` dan `generic`. Kelompokkan 1.139 temuan awal berdasarkan aturan dan komponen. Dahulukan rahasia, komunikasi HTTP, regex, kriptografi dan konfigurasi Nginx. Cocokkan duplikat dengan CodeQL dan Gitleaks.
- [ ] Selesaikan seluruh temuan kebenaran kode, gaya dan internasionalisasi. Untuk `jsx-not-internationalized`, pusatkan teks antarmuka dalam katalog bahasa Indonesia dan pertahankan interpolasi, label aksesibilitas dan pesan validasi. Untuk `react-props-spreading`, nyatakan properti yang diteruskan secara eksplisit. Uji alur formulir, navigasi, pengiriman data dan tampilan pesan pada browser.
- [ ] Jalankan pemindaian penuh dengan `--disable-nosem --error --strict`. Verifikasi cakupan terhadap 834 aturan dan 915 target awal serta jelaskan perbedaan jika isi repo berubah. Seluruh aturan harus tetap memblokir. Dilarang mengubah temuan menjadi peringatan, menambahkan pengecualian atau mempersempit cakupan untuk meluluskan CI.

## 3. Gunakan image upstream terbaru dan minimalkan pemeliharaan

- [ ] Inventarisasi target dengan `node scripts/ci/build-plan.mjs`. Cek rilis stabil terbaru dari penerbit saat implementasi, termasuk major terbaru; jangan mempertahankan major lama hanya agar CI hijau. Hindari rilis pratinjau dan tag `latest` yang tidak dapat diaudit. Catat tag versi terbaru dan digest yang diuji. Otomatiskan pembaruan tag dan digest melalui PR agar build dapat diulang. Build CI memakai `--pull` untuk menyegarkan tag. Digest yang dikunci tetap perlu diperbarui ketika upstream merilis image baru.
- [ ] Bandingkan draf Dockerfile dengan versi di Git dan base upstream. Hilangkan penyesuaian khusus pemindai seperti daftar panjang `apt purge`, upgrade massal OS, pin paket transitive, penghapusan npm, pip, uv, gosu atau aset vendor hanya demi menghilangkan temuan. Jangan nonaktifkan validasi masa berlaku repositori paket. Jangan mengganti pengecualian Trivy dengan daftar perintah kustom yang sama mahalnya untuk dirawat. Pertahankan hanya pemisahan build dan runtime, hak akses minimum, dependensi aplikasi, pemeriksaan kesehatan, serta isolasi tes, fixture dan mock dari produksi.
- [ ] Bila major terbaru mengubah kontrak, sertakan migrasi dan pengujian dalam perubahan yang sama. Jika ada ketidakcocokan yang belum teratasi, catat sebagai penghambat rilis. Jangan menjalankan image baru pada volume produksi untuk menguji migrasi.

| Target                               | Verifikasi saat beralih ke rilis terbaru                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node untuk API, MCP dan web platform | Selaraskan runtime, engines, npm dan alat CI. Uji modul native, koneksi antarservice, API, worker serta healthcheck frontend dengan backend aktif.                    |
| Nginx web PPID                       | Uji runtime non-root, routing, proxy, healthcheck dan aset statis dengan image unprivileged upstream.                                                                 |
| Python untuk adapter AI              | Sinkronkan lock dan versi Python. Uji startup, unggah, ekstraksi serta pencarian dokumen.                                                                             |
| PostgreSQL AI                        | Gunakan basis resmi dan hanya tambahkan ekstensi aplikasi yang diperlukan. Uji pemulihan data di lingkungan terisolasi, pgvector, AGE, kueri Cypher dan akses volume. |
| vLLM untuk MinerU dan ai-inference   | Sinkronkan `models.lock.json` dan tes profil. Verifikasi CUDA, parsing PDF sampai hasil, reranking GPU dan inspeksi image di `ai-server`.                             |

### Cara CI memutuskan hasil pemindaian

| Jalur                      | Keputusan                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trivy image dan filesystem | Evaluasi laporan penuh. Untuk **image Docker**, temuan kerentanan pada paket yang berasal dari image dasar rilis stabil upstream terbaru (terverifikasi tag/digest-nya) dilaporkan nonblokir meskipun `FixedVersion` terisi. Temuan pada paket/dependensi yang dipasang Dockerfile atau manifest aplikasi tetap memblokir bila `FixedVersion` terisi; tanpa versi perbaikan, status `affected`, `will_not_fix` atau `fix_deferred` nonblokir dan status lain yang tidak jelas memblokir. Untuk **filesystem**, `FixedVersion` terisi tetap memblokir dan tanpa perbaikan dengan status jelas nonblokir. Tidak ada berkas pengecualian per CVE. |
| npm audit                  | Perbaikan tersedia termasuk perubahan major tetap memblokir. Ketika npm tidak menawarkan perbaikan, verifikasi advisory GitHub untuk paket yang sama. Kegagalan resolver lokal saja tidak membuktikan bahwa upstream belum merilis perbaikan.                         |
| pip-audit                  | Periksa semua lima lock dengan hash. Daftar `fix_versions` kosong dilaporkan sebagai nonblokir. Daftar berisi versi perbaikan memblokir. Tidak ada aturan khusus Pillow.                                                                                                  |
| Dependency review PR       | Jalankan setelah audit dalam job yang sama. `allow-ghsas` diisi otomatis hanya dari GHSA tanpa perbaikan yang ditemukan pada run tersebut; tidak ada daftar ID manual. Pertahankan ambang `low`.                                                                             |
| Deprecation                | Tolak paket dengan metadata `deprecated` di lock npm serta peringatan deprecation saat instalasi, regenerasi lock atau eksekusi melalui `strict.mjs`. Tidak ada pengecualian ESLint maupun MinerU.                                                                             |

- [ ] Pindai ulang setiap build dan jadwal harian. Untuk dependensi aplikasi, jika perbaikan tersedia CI harus otomatis memblokir dan versi dinaikkan melalui manifest dan lock. Untuk paket bawaan image dasar, pastikan memakai rilis stabil upstream terbaru yang kompatibel; temuan pada paket bawaan image dasar tersebut dilaporkan tetapi tidak memblokir meskipun ada perbaikan dari upstream, dan jangan memelihara tambalan atau pembersihan lokal demi CI. Temuan tanpa perbaikan juga tidak boleh diubah menjadi alasan penyesuaian Dockerfile.
- [ ] Bangun dan inspeksi ulang semua target `linux/amd64` dengan SHA kandidat. Verifikasi tag/digest base image adalah rilis stabil upstream terbaru. Lampirkan jumlah temuan bawaan image upstream (nonblokir), temuan tanpa perbaikan (nonblokir) dan pemblokir secara terpisah untuk tiap target. Syarat lulus adalah nol pemblokir (nol kerentanan berperbaikan pada paket yang dipasang aplikasi/Dockerfile, nol temuan fs berperbaikan, rahasia/salah konfigurasi) dan nol deprecation, bukan nol seluruh kerentanan bawaan image upstream terbaru.
- [x] Uji kebijakan otomatis tanpa pengecualian terhadap laporan nyata MinerU v0.34.0 dari handoff. Dari 336 temuan, 298 tanpa perbaikan dilaporkan sebagai nonblokir dan 38 dengan perbaikan tetap memblokir. Pemindaian ulang adapter dengan Trivy 0.77.0 menghasilkan satu temuan Pillow tanpa perbaikan dan nol pemblokir. Hasil ini hanya memverifikasi klasifikasi pada image uji, bukan kelulusan image final.
- [x] Jalankan audit npm dan kelima lock Python dengan dependensi nyata. Pillow 13.0.0/CVE-2026-137940 dilaporkan sebagai nonblokir pada dua lock dan GHSA-nya diteruskan ke dependency review. Pada run yang sama, metadata deprecated `eslint@9.39.5` tetap menggagalkan audit. Migrasi ESLint masih wajib sebelum CI utama dapat hijau.

## 4. Verifikasi end-to-end dan bukti penutupan

- [ ] Jalankan `node scripts/test-security-ci.mjs`, pengujian kebijakan Trivy dan `npm run verify` pada checkout bersih dengan dependensi CI. Jalankan delapan pemindaian mode main. Uji di repo sementara bahwa kecocokan Gitleaks pada commit lama dan pelanggaran gaya Semgrep tetap menggagalkan CI. Hindari `continue-on-error`, pengecualian massal dan penonaktifan job.
- [ ] Uji integrasi PostgreSQL secara terpisah di lingkungan CI terisolasi agar masalah lanjutan terlihat lebih awal. Setelah image terbangun dan dependensi AI terpasang, jalankan `node scripts/ci/strict.mjs node scripts/ci/run-ai-plane.mjs --integration-only --postgres-image "$IMAGE_TAG"` dari root dengan tag image PostgreSQL kandidat.
- [ ] Sebelum merge, jalankan `node scripts/ci/approval.mjs --base <sha-base> --candidate <sha-head> --json`. Ikuti CODEOWNERS dan minta tag admin `quality-approved/<sha-head>` bila diwajibkan. Verifikasi `pr-validation` dan `trusted-quality-policy` pada kandidat final.
- [ ] Setelah merge, periksa run push untuk SHA terbaru di GitHub dengan PowerShell berikut. Jika run belum muncul, tunggu hingga GitHub mencatatnya. Simpan URL, SHA, hasil setiap job dan bukti uji layanan tanpa data sensitif.

```powershell
$sha = gh api repos/gemastik2026/gemastik/commits/main --jq .sha
$id = gh run list --workflow main.yml --branch main --event push --commit $sha --limit 1 --json databaseId --jq '.[0].databaseId'
if (-not $id -or $id -eq 'null') { throw 'Run push untuk SHA main belum ditemukan' }
gh run watch $id --exit-status
if ($LASTEXITCODE -ne 0) { throw "Main validation gagal pada run $id" }
$run = gh run view $id --json headSha,conclusion,jobs,url | ConvertFrom-Json
$jobs = @($run.jobs)
$db = @($jobs.steps | Where-Object name -like 'Jalankan integrasi database AI Plane*')
$scans = 'secrets','javascript-typescript','python','actions','semgrep','zizmor','config','fs'
foreach ($scan in $scans) {
    if ($jobs.name -notcontains "security / scan ($scan)") { throw "Pemindaian hilang untuk $scan" }
}
$images = @($jobs | Where-Object name -like 'build *')
if ($images.Count -ne 12) { throw 'Periksa perubahan matriks image produksi' }
foreach ($job in $images) {
    $step = @($job.steps | Where-Object name -eq 'Pindai image produksi')
    if ($step.Count -ne 1 -or $step[0].conclusion -ne 'success') { throw "Pemindaian gagal atau hilang pada $($job.name)" }
}
if ($run.headSha -ne $sha -or $run.conclusion -ne 'success' -or
    $jobs.name -notcontains 'security / security-validation' -or
    $jobs.name -notcontains 'release-validation' -or
    @($jobs | Where-Object conclusion -ne 'success').Count -gt 0 -or
    $db.Count -ne 1 -or $db[0].conclusion -ne 'success') { throw 'Validasi belum lengkap' }
$run.url
```

- [ ] Cocokkan jumlah dan nama target dengan matriks aktual. Skrip memakai 12 target saat ini dan nama langkah `Pindai image produksi`. Jika matriks berubah, perbarui ekspektasi sesuai hasil `node scripts/ci/build-plan.mjs`. Pastikan setiap pemindaian berjalan dan periksa ulang bahwa SHA masih merupakan HEAD `main`.
- [ ] Lampirkan bukti akhir pada SHA yang sama berupa nol temuan Gitleaks sepanjang riwayat (heads/tags remote; ref PR lama yang hanya dikelola GitHub dilaporkan terpisah), nol temuan Semgrep dan CodeQL, laporan seluruh pemindai dependensi dengan nol pemblokir, rincian kerentanan bawaan image upstream terbaru dan tanpa perbaikan beserta nol deprecation, serta hasil integrasi database dan uji layanan. Tandai selesai hanya setelah seluruh bukti tersedia.
