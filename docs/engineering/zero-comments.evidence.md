# Bukti penerapan zero-comments

## Kondisi awal

- SHA awal `854d135babc8fb47477885f721c0cdd2d5249d5d`, branch `main`.
- Working tree awal hanya berisi direktori rencana belum terlacak `docs/engineering/`.
- ESLint dan TypeScript awal lulus. Ruff dengan `--ignore-noqa` menemukan E402 pada tes preflight. Vitest awal mengalami kegagalan menjalankan fork worker pada Windows ketika build dan tes dijalankan secara paralel.
- Node lokal awal 24.20.0 dan npm 11.19.0. Verifikasi akhir menggunakan Node 22.24.0 dan npm 10.9.11. Build salinan SHA awal lulus pada Docker Desktop.
- GitHub menyediakan akses admin untuk `gemastik2026/gemastik`. Ruleset awal 29568835 mewajibkan PR dan riwayat linear, dengan nol review wajib dan tanpa status check.

## Kepemilikan dan bukti worker

Semua worker memakai `opencode-go/deepseek-v4.1-flash`.

| Worker | Wilayah                             | Hasil awal pemeriksaan worker                                       |
| ------ | ----------------------------------- | ------------------------------------------------------------------- |
| A      | Platform API                        | Lint, typecheck, build, 160 unit test, bootstrap DI                 |
| B      | Platform web                        | Lint, typecheck, build, 879 tes; 2 tes dilewati                     |
| C      | API dan MCP PPID, Dukcapil, DPMPTSP | Lint, typecheck, build enam workspace; 254 tes lulus dan 3 dilewati |
| D      | AI Plane                            | Ruff, SQLFluff, Hadolint, preflight dan model profile lulus         |
| E      | PPID web dan MCP Apps               | Lint, typecheck, build, 83 tes                                      |
| F      | Skrip dan infrastruktur             | Validator, sintaks JS, format, tes Compose tunnel lulus             |

## Verifikasi tambahan orchestrator

- Validator memeriksa 1.187 berkas dan melaporkan nol pelanggaran pada pemindaian sementara setelah gelombang kedua. Pemindaian akhir harus diulang pada SHA kandidat.
- Uji validator menerima data literal dan menolak 30 kasus negatif, termasuk komentar dalam badan fungsi PostgreSQL.
- Uji suppression melaporkan kesalahan asli pada kesepuluh workspace ESLint, Ruff E402, SQLFluff CV01 serta Hadolint DL3007.
- Uji Chromium memuat logo dinamis serta screenshot dengan cookie autentikasi dari server uji terisolasi. Kedua endpoint menolak permintaan tanpa cookie.
- PostgreSQL terisolasi menerapkan seluruh 25 migrasi dari SHA awal, kemudian 202 tes Platform API lulus pada database tersebut setelah bootstrap dan discovery katalog PPID.
- Instalasi baru menggunakan SQL yang sudah dibersihkan, bootstrap produksi pada database khusus tes, dan discovery server PPID lokal. Seluruh 202 tes API Platform lulus melalui `npm run test:platform-database` setelah asersi skema diperbarui untuk memeriksa fungsi validasi revisi yang dipanggil.
- Kebijakan dari sumber tepercaya menerima kandidat bersih dan menolak delapan perubahan pada workspace Git sementara.

- ESLint efektif dibandingkan dengan SHA awal pada 824 berkas JS/TS di sepuluh workspace. Severity dan cakupan ignore sama, konfigurasi inline dinonaktifkan.
- Tes PPID API (35), PPID lintas proses (3), Dukcapil dan DPMPTSP lintas proses (3) lulus.
- Fixture yang sebelumnya hilang dipulihkan dari riwayat Git. Tes kontrak Python (9) dan evaluasi knowledge (11) lulus. Pytest AI Plane pada kontainer Python 3.13 menghasilkan 203 lulus, 30 dilewati. Sebelas dari 13 tes Bats lulus; dua tes merujuk runbook yang hilang, yang kemudian dibuat kembali sesuai konfigurasi saat ini.
- Instalasi bersih Windows dengan Node 22 gagal karena better-sqlite3 membutuhkan Visual Studio C++ Build Tools. Verifikasi Linux disiapkan untuk mengatasi kendala tersebut.

Hasil sementara belum menjadi bukti rilis. Pemeriksaan akhir, review independen, SHA PR dan hasil GitHub Actions masih harus dicatat.

## Tindak lanjut audit independen

- Reviewer OpenCode DeepSeek V4.1 Flash memeriksa diff dan mengidentifikasi celah parser, perlindungan masukan CI, generator UI, pin paket Debian, dan batas modul Nest. Modul fitur dan middleware instansi dikembalikan ke batas asli, dengan token konstruktor Nest yang diperiksa melalui Reflect.construct. Lint, typecheck, build, dan tes enam workspace kembali lulus.
- Pemindaian setelah perbaikan melaporkan 1.226 berkas dan nol pelanggaran. 41 kasus negatif validator dan 16 percobaan pelemahan kebijakan lulus. Bundle MCP Apps diverifikasi sebagai HTML/CSS/JS dan generator dibuat ulang tanpa penanda komentar. Kedua lockfile AI terverifikasi identik melalui generator.
- 204 tes Platform API lulus, termasuk bootstrap modul API dan worker di PostgreSQL terisolasi. Seluruh 13 tes Bats lulus. Model LightRAG diinisialisasi dengan PostgreSQL kandidat terisolasi. Tes ledger keamanan dan backup-restore AGE/pgvector lulus. Dockerfile adapter AI, PostgreSQL AI, dan Platform API dengan snapshot Debian berhasil dibangun.
- Checkout Linux Node 22 pada SHA d41be0e044975a4210770265cd7a133e94362bd0 berhasil menjalankan npm run verify, termasuk lint, typecheck, test, build dan Compose. SHA kandidat sesudah audit tetap memerlukan pemeriksaan CI.
- Diff AGENTS.md terhadap SHA awal kosong.
- Ruleset main 29568835 aktif, tanpa bypass. Wajib PR, satu approval, review CODEOWNERS, approval atas push terakhir, riwayat linear dan check zero-comments, strict-lint, quality-policy, typecheck, test, build, e2e, ai-plane-test, serta trusted-quality-policy. Ruleset tag 29910076 membatasi pembuatan tag persetujuan kualitas pada admin repo. Ruleset 29910080 melarang pengubahan dan penghapusan tag tersebut tanpa bypass.

Tes live AI yang dilewati dan pengujian browser lintas layanan di luar harness gambar belum tercatat sebagai lulus. Pemeriksaan merge dan CI kandidat tetap terbuka.

## Kontrol GitHub

Organisasi menggunakan GitHub Free. Maintainer menyetujui penggunaan kontrol
repo yang tersedia tanpa instalasi GitHub App khusus. Check CI standar
diwajibkan dari GitHub Actions (integration ID 15368). Status
`trusted-quality-policy` wajib, tetapi ruleset tidak dapat membedakan
status yang dibuat workflow tepercaya dari status dengan nama yang sama
yang dibuat oleh pemegang izin tulis. Pemeriksaan tepercaya dari
`pull_request_target` membaca workflow dan parser dari revisi dasar,
membandingkan kandidat tanpa mengeksekusi kode kandidat, dan hanya
membolehkan perubahan masukan terlindungi melalui tag persetujuan SHA
yang dibuat admin.

Pada PR pertama, workflow tepercaya belum terdapat pada `main`.
Maintainer menjalankan pemeriksaan independen untuk SHA kandidat dan
memeriksa status, identitas pembuat status, serta hasil run sebelum merge.
Pada PR berikutnya, review CODEOWNERS wajib memeriksa perubahan workflow,
status dari sumber dasar tepercaya, dan tag persetujuan yang berlaku.
Kontrol ini tidak memberikan jaminan isolasi sumber status yang setara
dengan required workflow terpusat atau GitHub App dengan integration ID
khusus. Keterbatasan tersebut merupakan risiko yang diterima secara
eksplisit oleh pemilik repo.

## PR dan CI awal

- Draft [PR #12](https://github.com/gemastik2026/gemastik/pull/12), kandidat
  awal `96ee10a837bfba9f61dfa2daee5937c1e7f6ab70`.
- [Run push 50362833979](https://github.com/gemastik2026/gemastik/actions/runs/50362833979)
  menghasilkan delapan job hijau pada kandidat awal.
- Pada SHA yang sama, PR sementara diubah menjadi siap direview. GitHub
  melaporkan `mergeStateStatus=BLOCKED`, `reviewDecision=REVIEW_REQUIRED`,
  dan `isDraft=false`. PR dikembalikan ke draft karena pengujian tambahan
  masih berlangsung. Ini mengonfirmasi bahwa blokir review tetap berlaku
  ketika PR sudah siap direview.
- Tag `quality-v1` dibuat oleh admin pada SHA kandidat awal. Perubahan
  selanjutnya memerlukan tag `quality-approved/<SHA>` yang tidak dapat
  dipindahkan, setelah pemeriksaan independen terhadap SHA tersebut.

## Pemeriksaan terakhir sebelum pembekuan kandidat

- Run push dan [run PR 50362837600](https://github.com/gemastik2026/gemastik/actions/runs/50362837600) pada SHA awal 96ee10a8 berhasil pada seluruh delapan job.
- Audit independen kedua menemukan celah pada masukan kebijakan, parser blok tertanam, dan lifecycle tag persetujuan. Masukan fixture golden, model lock dan konfigurasi build dilindungi. Pembanding efektif memakai revisi dasar secara terpisah dari SHA kandidat yang disetujui. Uji negatif kini membuktikan pelemahan lint/typing gagal walaupun kandidat memiliki persetujuan file. Penanganan rebase membandingkan tree commit hasil merge dengan tree tag yang disetujui.
- Validator menerima data literal dan menolak 56 kasus negatif. Pemindaian juga meliputi atribut HTML, perintah Compose, shell workflow, heredoc dengan interpreter terbungkus, argumen interpreter dan SQL escape string.
- Browser Platform nyata lulus melalui npm run test:browser-platform. API dan web dibangun dari source, memakai PostgreSQL dan SeaweedFS yang terisolasi, kredensial baru, serta port loopback. Login UI, unggah dan penggantian logo, logo detail dan sidebar workspace, pembacaan byte terautentikasi, penolakan anonim 401, dan logo lama 404 lulus. Screenshot 32x18 dimuat dari API dan byte cocok; polling dari queued ke completed, penghentian polling setelah terminal dan unmount, serta reset saat pergantian job lulus. Katalog skill, detail koneksi, detail skill dan pencarian lulus. Fixture katalog dan hasil scrape ditanam langsung di database/object storage QA; worker scraping, attachment dan knowledge tidak berjalan. Semua sumber daya project quality-browser dibersihkan.
- Pemeriksaan status GitHub pada PR siap review menunjukkan BLOCKED dan REVIEW_REQUIRED pada SHA awal. Review manusia pemilik kode tetap wajib.

## Pemeriksaan AI yang memerlukan GPU khusus QA

Pemilik repo mengonfirmasi belum tersedia lingkungan GPU QA terpisah dan meminta seluruh pekerjaan lain dilanjutkan, dengan tes live dicatat belum terverifikasi. Host AI produksi memiliki kedua GPU aktif dengan kebutuhan VRAM tinggi dan tidak digunakan untuk menjalankan fixture atau acceptance test. Dua tes kontrak Ollama Platform web, acceptance kualitas golden, multimodal, reranking, isolasi workspace, pipeline dokumen dan fault injection live AI Plane belum dinyatakan lulus.

Harness acceptance menggunakan klien HTTP yang menandatangani request, workspace QA bernamespace acak, pemrosesan berkas nyata, dan pembersihan dokumen. Fixture golden dipulihkan dan isi dokumen diperiksa. Klien menolak endpoint non-loopback dan port adapter produksi. Kompilasi, tes transport HTTP terisolasi, validasi tanda tangan, Ruff, dan koleksi pytest berhasil.

Untuk melanjutkan tes live, sediakan checkout terpisah pada host QA dengan model yang sesuai models.lock.json. Salin fixture systems/ai-plane/tests/fixtures/compose.env menjadi .env pada direktori AI Plane di checkout QA, tetapkan AI_PLANE_HOME dan AI_PLANE_INDEX_SLOT khusus QA, dan jalankan Ollama QA pada port host 51434. Gunakan project Compose khusus dengan overlay compose.test.yml. Konfigurasi overlay telah diverifikasi mengekspos adapter 59621, PostgreSQL 55432, MinerU 58000, reranker 58001, dan Firecrawl 53002, seluruhnya pada loopback saja.

Aktifkan AI_PLANE_INTEGRATION=1 dan atur lingkungan pengujian sesuai stack QA untuk acceptance dan pipeline dokumen. Untuk kontrak Ollama Platform, aktifkan RUN_OLLAMA_CONTRACT=true dengan URL Ollama dan adapter QA. Fault injection memerlukan skenario gangguan dependensi pada stack QA yang dapat dihentikan atau dipulihkan tanpa dampak ke produksi.
