# Rencana penerapan kode tanpa komentar dan tanpa suppression

Status implementasi berlangsung pada satu [PR #12](https://github.com/gemastik2026/gemastik/pull/12). Lihat [inventaris awal](zero-comments.inventory.md), [catatan invarian desain](architecture-invariants.md), dan [bukti verifikasi](zero-comments.evidence.md). Bukti CI untuk SHA final dan hasil pemeriksaan maintainer dicatat pada PR. Tes live AI tetap belum terverifikasi sesuai keputusan pemilik repo.

Target rilis adalah satu PR ke `main` yang membersihkan seluruh pelanggaran lama dan langsung memberlakukan aturan yang sama untuk manusia maupun agen AI. Jangan mengubah berkas `AGENTS.md` mana pun. CI harus menolak perubahan yang melanggar sebelum merge.

## 1. Tetapkan cakupan

| Objek                                                                                                        | Keputusan                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Source, skrip, konfigurasi, migrasi, test, fixture, mock, workflow dan kode hasil generator yang dilacak Git | Periksa seluruh berkas, termasuk yang tidak berubah dalam PR                                                   |
| Komentar baris, blok, JSX, HTML, JSDoc, TODO, FIXME dan kode yang dikomentari                                | Hapus dan tolak kemunculan baru                                                                                |
| Docstring Python                                                                                             | Hapus docstring dokumentatif setelah memeriksa pemakaian `__doc__`, introspeksi, CLI dan generator dokumentasi |
| Suppression lint, type check, format dan coverage                                                            | Larang baik per baris, per berkas maupun melalui daftar suppression terpisah                                   |
| Shebang dan direktif wajib interpreter atau compiler                                                         | Izinkan hanya bentuk dan posisi yang dibutuhkan untuk eksekusi, dengan pengujian spesifik                      |
| Markdown, termasuk seluruh `AGENTS.md`                                                                       | Di luar pemindaian kode. Simpan alasan desain yang masih relevan di `docs/`                                    |
| String, URL, regex, data literal dan penanda warna                                                           | Pertahankan isi dan perilakunya                                                                                |

Tidak ada kuota pelanggaran lama, masa transisi, atau pengecualian berdasarkan identitas pembuat perubahan. Jangan menghapus pemberitahuan lisensi wajib. Jika ditemukan, selesaikan kewajiban distribusi sebelum merge.

## 2. Inventarisasi dan ukur kondisi awal

Audit awal menemukan 774 komentar dalam 241 dari 885 berkas JS dan TS yang diperiksa. Jumlah itu mencakup 217 JSDoc dan 63 arahan ESLint untuk menonaktifkan aturan. Pemindaian awal juga menemukan 37 suppression `no-extraneous-class` serta satu pelanggaran Ruff E402 saat `noqa` diabaikan. Angka ini hanya membantu pembagian kerja.

- [x] Catat SHA awal, status working tree dan hasil lint, typecheck, build serta pengujian sebelum perubahan. Pisahkan masalah lingkungan dari kegagalan kode.
- [x] Inventarisasi berkas dari Git. Kelompokkan berdasarkan bahasa, fungsi, generator dan pemilik. Sertakan berkas tanpa ekstensi, dotfile, template, patch, skrip Bats, Gherkin dan konfigurasi layanan.
- [x] Petakan setiap format ke parser atau klasifikasi eksplisit sebagai data, dokumentasi atau biner. Format sumber yang belum dikenali harus menggagalkan pemeriksaan dengan alasan yang jelas.
- [x] Catat konfigurasi efektif seluruh workspace, termasuk pengecualian test yang sudah ada. Pertahankan tingkat pemeriksaan saat ini sebagai batas minimum. Jangan memperluas daftar ignore atau memindahkan suppression ke konfigurasi.
- [x] Jalankan linter dengan suppression dinonaktifkan. Bagikan daftar pelanggaran dan berkas kepada pemilik masing-masing.

## 3. Bangun pemeriksaan yang sama untuk lokal dan CI

### Validator komentar

- [x] Buat `scripts/verify-comments.mjs` dan skrip npm `verify:comments`. Hubungkan ke `quality` sehingga ikut dijalankan oleh `npm run verify`.
- [x] Pindai seluruh berkas terlacak di CI. Sertakan berkas baru yang belum di-stage dan tidak diabaikan Git ketika dijalankan lokal. Gunakan keluaran Git dengan pemisah NUL serta path portabel Windows dan Linux.
- [x] Gunakan parser TypeScript ESLint untuk JS, TS dan JSX, `tokenize` serta `ast` untuk Python, lexer SQLFluff untuk PostgreSQL, dan parser sesuai format untuk bahasa lain. Periksa blok skrip yang dapat dieksekusi di HTML, Dockerfile dan workflow. Bedakan komentar dari isi heredoc, string SQL dan data.
- [x] Tolak suppression seperti `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `noqa`, `type: ignore`, `prettier-ignore`, `fmt: off` dan berkas `eslint-suppressions.json`. Jangan mencocokkan kosakata tersebut secara membabi buta di dalam string.
- [x] Laporkan path, baris, kolom, kategori dan ringkasan jumlah pelanggaran. Kembalikan status gagal jika ada pelanggaran, parser hilang, pembacaan gagal atau sintaks tidak dapat diproses. Jangan cetak isi rahasia dari konfigurasi.

### Penegakan aturan linter

| Alat                         | Perubahan                                                                                                                                            | Bukti yang diperlukan                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint                       | Terapkan `linterOptions.noInlineConfig: true` pada seluruh factory di [konfigurasi bersama](../../eslint.config.mjs). Pertahankan `--max-warnings 0` | Periksa konfigurasi efektif Node, React dan Next di sepuluh workspace dan pastikan pelanggaran tetap terdeteksi saat diberi suppression |
| Ruff                         | Jalankan `ruff check . --ignore-noqa`                                                                                                                | E402 di `systems/ai-plane/tests/release/test_preflight.py` hilang setelah struktur import diperbaiki                                    |
| SQLFluff                     | Jalankan `sqlfluff lint . --disable-noqa`                                                                                                            | Query yang melanggar aturan tetap gagal dengan arahan `noqa`                                                                            |
| Hadolint                     | Tambahkan `--disable-ignore-pragma` di [runner Dockerfile](../../scripts/lint-dockerfiles.mjs)                                                       | Pelanggaran yang diberi pragma tetap gagal                                                                                              |
| TypeScript dan Python typing | Tolak arahan suppression melalui validator dan jalankan pemeriksaan tipe proyek                                                                      | Contoh suppression gagal meski diterima compiler                                                                                        |

## 4. Bersihkan repo dengan agent swarm

Orchestrator menyimpan daftar kepemilikan berkas, mengelola konfigurasi bersama dan mengintegrasikan hasil. Jalankan hingga tiga worker paralel per gelombang. Setiap berkas hanya memiliki satu penulis. Selesaikan validator terlebih dahulu agar semua worker dapat memeriksa hasil dengan aturan yang sama.

| Gelombang | Worker              | Kepemilikan                                                                       |
| --------- | ------------------- | --------------------------------------------------------------------------------- |
| 1         | A                   | `systems/platform/api/`                                                           |
| 1         | B                   | `systems/platform/web/` kecuali `AGENTS.md`                                       |
| 1         | C                   | API dan MCP server di `systems/ppid/`, `systems/dukcapil/` dan `systems/dpmptsp/` |
| 2         | D                   | `systems/ai-plane/` termasuk Python, SQL dan skrip rilis                          |
| 2         | E                   | `systems/ppid/web/` dan `packages/mcp-apps/`                                      |
| 2         | F                   | Skrip root, infrastruktur dan sisa inventaris yang ditugaskan secara eksplisit    |
| 3         | Reviewer independen | Audit diff dan hasil pengujian tanpa mengubah berkas                              |

Orchestrator memegang seluruh konfigurasi lint, manifest, lockfile, validator, workflow dan aturan kepemilikan. Worker meneruskan kebutuhan perubahan lintas batas kepada orchestrator.

### Kontrak worker

- [x] Hapus komentar biasa dengan mempertahankan pemisah token, pergantian baris yang memengaruhi sintaks dan isi literal. Pindahkan alasan desain penting ke dokumentasi. Perbaiki sumber generator lalu regenerasi keluarannya.
- [x] Perbaiki penyebab setiap pelanggaran. Dilarang menambah anggota kelas palsu, cast yang tidak aman, penundaan eksekusi semu, pengecualian baru atau pengurangan cakupan test untuk membuat pemeriksaan lolos.
- [x] Jalankan validator, lint, typecheck dan test relevan. Laporkan berkas yang berubah, perintah beserta hasilnya, risiko perilaku dan konflik yang belum selesai.

### Kasus yang memerlukan verifikasi perilaku

| Area                      | Tindakan dan bukti                                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| NestJS                    | Uji solusi untuk satu module lebih dahulu. Pertahankan kontrak dependency injection, bootstrap dan resolusi provider. Jangan mengaktifkan `allowWithDecorator` atau menambah anggota kelas semu. Jika tidak ada solusi yang memenuhi kontrak dan aturan, dokumentasikan konflik dan blokir merge |
| React Hooks               | Perbaiki state turunan, dependency dan cleanup. Uji pergantian job, polling, unmount dan respons yang datang terlambat                                                                                                                                                                           |
| React Refresh dan Next.js | Pisahkan ekspor nonkomponen. Uji logo dinamis dan screenshot dari API terautentikasi setelah memperbaiki rendering gambar                                                                                                                                                                        |
| MCP Apps                  | Migrasikan API deprecated dan uji inisialisasi, pembaruan state host serta pelepasan koneksi                                                                                                                                                                                                     |
| AI Plane                  | Perbaiki tipe atribut dan urutan import. Jalankan test preflight serta inisialisasi model                                                                                                                                                                                                        |
| SQL dan deployment        | Periksa checksum migrasi dan mekanisme upgrade sebelum mengubah SQL. Uji instalasi baru dan upgrade pada salinan data terisolasi                                                                                                                                                                 |

## 5. Lindungi pemeriksaan CI

- [x] Tambahkan `.github/workflows/quality.yml` untuk setiap PR dan push tanpa filter path yang melewatkan pemeriksaan wajib. Sediakan job `zero-comments`, `strict-lint` dan `quality-policy`. Wajibkan juga typecheck, test, build dan E2E.
- [x] Buat `scripts/verify-quality-policy.mjs` untuk mendeteksi pengurangan severity, perluasan ignore, perubahan cakupan file, penambahan baseline, pelemahan strict typing, penghapusan perintah dan perubahan workflow. Bandingkan konfigurasi efektif dengan revisi dasar tepercaya.
- [x] Lindungi validator, konfigurasi, manifest, workflow dan `.github/CODEOWNERS` sendiri dengan review wajib dari maintainer yang memiliki akses tulis. Review tidak mengizinkan pelemahan aturan untuk meloloskan pelanggaran.
- [ ] Jalankan pemeriksaan kebijakan dari sumber tepercaya yang tidak dapat diganti oleh PR. Untuk PR pertama, gunakan pemeriksaan independen yang sudah dikendalikan maintainer dan verifikasi SHA kandidat sebelum merge. Jangan menjalankan kode PR dengan token tulis atau rahasia produksi.
- [x] Verifikasi fitur yang tersedia di GitHub dan hak admin. Atur ruleset `main` agar mewajibkan PR, review pemilik kode dan status checks dari sumber yang ditentukan. Batasi bypass dan direct push. Simpan bukti pengaturan serta hasil uji blokir merge.

## 6. Kriteria selesai dan bukti rilis

Gunakan workspace sementara untuk kasus negatif. Jangan memasukkan berkas berisi pelanggaran ke source produksi. Jalankan uji integrasi di lingkungan terisolasi dan pastikan test, fixture serta mock tidak aktif di production.

| Skenario                                                               | Hasil wajib                                                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Komentar tunggal di setiap format, termasuk test, JSX dan workflow     | Validator gagal di lokasi yang benar                                                                 |
| Pelanggaran nyata disertai suppression                                 | Validator menolak suppression dan linter yang mendukung mode ketat tetap melaporkan pelanggaran asli |
| URL, regex, warna, string berisi penanda komentar dan shebang valid    | Lolos tanpa mengubah isi                                                                             |
| Parser gagal, bahasa baru atau berkas tidak terbaca                    | Pemeriksaan gagal dengan diagnosis yang dapat ditindaklanjuti                                        |
| PR menonaktifkan validator, menurunkan severity atau memperluas ignore | Pemeriksaan tepercaya mendeteksi perubahan dan merge diblokir                                        |
| PR bersih                                                              | Semua pemeriksaan wajib hijau pada SHA yang akan di-merge                                            |

- [ ] Pastikan jumlah komentar terlarang, suppression, lint error, warning dan type error semuanya nol. Pastikan seluruh `AGENTS.md` identik dengan revisi awal.
- [ ] Jalankan `npm run verify` dari checkout bersih. Catat hasil verifikasi layout, dokumentasi, lint, format, typecheck, test, build dan Compose.
- [ ] Jalankan E2E lintas layanan dan browser untuk alur terdampak sesuai [panduan kontribusi](../../CONTRIBUTING.md). Catat SHA, lingkungan, perintah, hasil serta tautan run CI. Pengujian yang dilewati tetap berstatus belum selesai.
- [x] Reviewer memeriksa seluruh diff untuk perubahan perilaku, kehilangan dokumentasi penting, pengurangan cakupan test dan bypass. Tutup setiap temuan sebelum merge.
- [x] Gunakan conventional commit dan judul PR berbahasa Indonesia, misalnya `feat(ci): terapkan larangan komentar dan suppression di seluruh repo`. Gabungkan pembersihan dan enforcement dalam satu PR setelah seluruh bukti tersedia.
