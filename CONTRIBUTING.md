# Panduan kontribusi

[Kembali ke Gemastik](README.md)

## Menyiapkan workspace

Siapkan Git, Node.js 22.x, dan npm 10.x. Jalankan perintah dari root repositori.
Instalasi penuh memerlukan Python dan toolchain C++ untuk modul native
`better-sqlite3`. Di Windows gunakan Visual Studio Build Tools dengan beban
kerja Desktop development with C++. Di Linux siapkan `make` dan `g++`.
Pada checkout baru, pasang dependensi dari lockfile dan kompilasi
[paket MCP Apps](packages/mcp-apps/README.md) sebelum menguji server MCP di host.

```sh
npm ci --legacy-peer-deps --include=optional
npm run build --workspace @gemastik/mcp-apps
python -m pip install -r scripts/requirements-quality.in
```

`npm ci` mengganti instalasi `node_modules`. Untuk menjalankan aplikasi
dengan Docker, lihat [mulai cepat](README.md#mulai-cepat-untuk-pengembangan).

## Kebijakan kode dan pemeriksaan CI

Source, skrip, migrasi, konfigurasi, tes, fixture, mock, dan kode generator
yang dikomit harus bebas komentar dokumentatif serta suppression lint,
typing, format, dan coverage. Letakkan alasan desain pada dokumentasi Markdown
dan gunakan identifier serta struktur program yang menjelaskan perilaku.
Shebang serta direktif eksekusi yang diperlukan diperiksa berdasarkan
format dan posisinya.

Jalankan pemeriksaan berikut sebelum mengirim perubahan.

```sh
npm run verify:comments
npm run test:comments
npm run verify
```

GitHub mewajibkan pemeriksaan dan PR. Review kode bersifat opsional. Perubahan file
yang dilindungi, seperti konfigurasi lint, manifest, lockfile, skrip quality
dan suite tes, diperiksa secara independen oleh maintainer sebelum tag
`quality-approved/<SHA>` dibuat. Tag persetujuan menunjuk SHA kandidat secara
tepat dan tidak dapat diubah. Persetujuan tidak boleh menurunkan severity,
cakupan pemeriksaan, atau tingkat typing. Jalankan
`node scripts/verify-quality-policy.mjs <SHA-dasar> <SHA-kandidat>`
untuk membandingkan konfigurasi efektif dan masukan terlindungi.

GitHub Free membatasi sumber status CI standar ke GitHub Actions, sedangkan
status `trusted-quality-policy` dapat dibuat oleh pemegang izin tulis. Untuk PR
pertama, maintainer memeriksa SHA, tag dan identitas pembuat status. PR berikutnya
menjalankan pemeriksaan masukan terlindungi dari revisi dasar tepercaya melalui
`pull_request_target`. Perubahan masukan terlindungi memerlukan tag admin.

## Memilih pemeriksaan

| Perintah                                                | Cakupan                                                                                      |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run verify:docs`                                   | Tautan lokal, navigasi README, dan nama skrip npm                                            |
| `npm run lint` dan `npm run typecheck`                  | ESLint dan TypeScript di workspace                                                           |
| `npm run format:check`                                  | Format Prettier tanpa menulis                                                                |
| `npm run lint:python` dan `npm run format:check:python` | Ruff                                                                                         |
| `npm run lint:sql` dan `npm run lint:docker`            | SQLFluff dan Hadolint                                                                        |
| `npm run quality`                                       | Seluruh pemeriksaan statis kode dan format di atas                                           |
| `npm test`                                              | Tes workspace npm                                                                            |
| `npm run verify:compose`                                | Konfigurasi gabungan dan mandiri menggunakan berkas contoh                                   |
| `npm run build`                                         | Build image melalui Compose                                                                  |
| `npm run verify`                                        | Struktur, dokumentasi, kontrak PPID, Dockerfile, kualitas, tes workspace, build, dan Compose |

Untuk menerapkan format, gunakan `npm run format` dan `npm run format:python`.
Tinjau diff sebelum menyertakan perubahan di luar pekerjaan Anda.

## Pengujian lintas layanan

Jalankan pengujian berikut secara terpisah dari `npm run verify` di lingkungan
uji. Jangan arahkan pengujian ke data produksi. Gunakan fixture hanya untuk tes.

```sh
npm run test:ppid-api
npm run test:ppid-cross-plane
npm run test:instansi-cross-plane
```

- Tes API PPID memakai PostgreSQL sementara melalui Docker jika
  `PPID_TEST_DATABASE_URL` kosong. Jika diisi, gunakan database khusus pengujian.
- Tes lintas layanan PPID menjalankan klien MCP, server MCP, API, dan PostgreSQL.
- Tes Dukcapil dan DPMPTSP memeriksa pembuatan pengajuan, idempotensi, pelacakan,
  dan penulisan ke SQLite terpisah. Lihat juga [pengujian Platform](systems/platform/docs/testing.md).

## Memelihara dokumentasi

Gunakan bahasa Indonesia untuk penjelasan. Dokumentasikan detail di sistem
pemiliknya dan tautkan dari induknya. Gunakan tautan relatif agar navigasi
berfungsi di checkout lokal dan di Git. Tulis perintah dari root, sertakan
`--workspace` untuk skrip paket, dan pisahkan pengembangan, pengujian, serta produksi.

Jalankan `npm run verify:docs` setelah mengubah dokumen. Pemeriksaan ini
tidak menjalankan perintah yang didokumentasikan atau menghubungi URL eksternal.
Uji juga alur yang berubah dan cocokkan hasilnya dengan panduan.

## Alat pemeriksaan kode

### TypeScript, ESLint, dan Prettier

Versi tooling dikunci di `package.json` dan `package-lock.json`.

- TypeScript `6.0.3`
- ESLint `9.39.5`
- typescript-eslint `8.64.0`
- Prettier `3.10.2`

Konfigurasi ESLint bersama berada di `eslint.config.mjs` di root monorepo.
Berkas TypeScript/TSX memakai `strictTypeChecked` dengan
`projectService`. Berkas JavaScript/MJS/CJS memakai aturan `recommended`.
Workspace Next.js memakai aturan Next.js/React, sedangkan workspace Vite memakai
aturan React, React Hooks, dan React Refresh.

Prettier memakai double quotes, semicolon, lebar 100 kolom, dan LF. Output build,
cache, lockfile, serta tipe hasil generate dikecualikan melalui `.prettierignore`.

### Pemasangan Ruff 0.14.0

Ruff adalah satu-satunya alat lint dan format Python yang dipakai di repositori
ini. Gunakan versi yang sama dengan AI Plane.

```bash
# Linux/macOS (disarankan)
pipx install ruff==0.14.0

# Alternatif dengan Python
python -m pip install --user ruff==0.14.0
```

Ruff juga tersedia dalam grup dependensi `test` di
`systems/ai-plane/pyproject.toml`. Pastikan direktori skrip Python ada di
`PATH`, lalu periksa versinya dengan perintah berikut.

```bash
ruff --version
# ruff 0.14.0
```

Kode Python berada di `systems/ai-plane/`. Konfigurasi
`systems/ai-plane/ruff.toml` menetapkan `target-version = "py313"` dan
`line-length = 100`. API Platform, PPID, Dukcapil, dan DPMPTSP menggunakan
TypeScript dengan NestJS.

### Pemasangan SQLFluff 4.6.0

```bash
# Linux/macOS (disarankan)
pipx install sqlfluff==4.6.0

# Alternatif dengan Python
python -m pip install --user sqlfluff==4.6.0
```

Pastikan direktori script Python (misalnya `~/.local/bin` atau
`%APPDATA%\Python\Python3xx\Scripts`) ada di `PATH`, lalu periksa versi yang terpasang.

```bash
sqlfluff --version
# sqlfluff, version 4.6.0
```

Konfigurasi di `.sqlfluff` memakai dialek `postgres`, templater `raw`, aturan
`CV01`, `CV05`, dan `LT12`, serta `large_file_skip_byte_limit = 0` agar berkas
SQL besar tetap diperiksa. `.sqlfluffignore` mengecualikan output build dan
dependency.

### Pemasangan Hadolint 2.16.1

Unduh binary rilis `v2.16.1` dari
<https://github.com/hadolint/hadolint/releases/tag/v2.16.1>, lalu letakkan
`hadolint` (Windows: `hadolint.exe`) di `PATH`.

```bash
# Linux x86_64
curl -fsSL -o hadolint https://github.com/hadolint/hadolint/releases/download/v2.16.1/hadolint-Linux-x86_64
chmod +x hadolint && sudo mv hadolint /usr/local/bin/

# Windows (PowerShell), lalu tambahkan folder tujuan ke PATH
Invoke-WebRequest -Uri https://github.com/hadolint/hadolint/releases/download/v2.16.1/hadolint-Windows-x86_64.exe -OutFile hadolint.exe
```

Periksa versi yang terpasang.

```bash
hadolint --version
# Haskell Dockerfile Linter 2.16.1
```

Konfigurasi ada di `.hadolint.yaml` dengan `failure-threshold: style`.
`npm run lint:docker` memakai `scripts/lint-dockerfiles.mjs` untuk menemukan
`Dockerfile`, `*.Dockerfile`, dan `Dockerfile.*` secara portabel di Windows dan
Linux, termasuk berkas yang belum di-stage.
