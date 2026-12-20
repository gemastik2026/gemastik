# Panduan kontribusi

[Kembali ke Gemastik](README.md)

## Menyiapkan workspace

Siapkan Git, Node.js `22.24.0`, dan npm 10.x sesuai `.nvmrc` dan batas `engines` di
`package.json`. Jalankan perintah dari root repositori.
Instalasi penuh memerlukan Python 3.13 dan toolchain C++ untuk modul native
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
npm run test:ci-impact
npm run test:ci-policy
npm run test:static-analysis
npm run verify:static-coverage
npm run verify:any
npm run knip
npm run knip:strict
npm run verify
```

CI memakai dua status wajib untuk setiap PR ke `main`: `pr-validation` dari
GitHub Actions dan `trusted-quality-policy` dari workflow tepercaya.
Perubahan rutin seperti source,
dokumentasi, dan penambahan atau perbaikan unit test biasa tidak memerlukan
tag admin atau review wajib. Perubahan dengan dampak luas memerlukan review
@mfaishalif melalui [CODEOWNERS](.github/CODEOWNERS). Hanya @mfaishalif yang
dapat melewati review melalui PR. Kedua status CI tetap wajib untuk semua orang.
Perubahan kontrol CI memerlukan tag admin
`quality-approved/<SHA>` yang menunjuk persis SHA head final; tag tidak pernah
membuat konfigurasi yang lebih lemah lulus.

Pemisahan suite tes:

- `npm run test:unit` menjalankan unit test Vitest/Python yang tidak memerlukan
  database eksternal.
- `npm run test:integration` menjalankan integrasi dengan PostgreSQL sementara
  atau SQLite terpisah.
- Skrip E2E, lintas layanan, acceptance Gov-Agent, inference langsung, publikasi
  image, dan deployment tidak dijalankan CI. Jalankan manual di lingkungan uji
  sesuai bagian [pengujian lintas layanan](#pengujian-lintas-layanan).

Workflow:

- `fast.yml` memberi umpan balik cepat pada push branch tanpa PR aktif dan
  berhenti sebelum instalasi bila PR terbuka terdeteksi.
- `pr.yml` memvalidasi gabungan PR dengan base, menghitung dampak, dan selalu
  menjalankan job akhir `pr-validation`.
- `trusted-quality.yml` membaca objek kandidat sebagai data tanpa mengeksekusi
  kode kandidat, memeriksa tag dan SHA, lalu menulis
  `trusted-quality-policy`.
- `main.yml` memvalidasi seluruh repo dan membangun setiap image produksi unik
  sekali.

## Memilih pemeriksaan

| Perintah                                                | Cakupan                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| `npm run verify:docs`                                   | Tautan lokal, navigasi README, dan nama skrip npm             |
| `npm run lint` dan `npm run typecheck`                  | ESLint dan TypeScript di workspace                            |
| `npm run format:check`                                  | Format Prettier tanpa menulis                                 |
| `npm run lint:python` dan `npm run format:check:python` | Ruff seluruh aturan stabil                                    |
| `npm run lint:sql` dan `npm run lint:docker`            | SQLFluff seluruh aturan dan Hadolint                          |
| `npm run verify:static-coverage`                        | Inventaris Git dibanding program compiler dan cakupan ESLint  |
| `npm run verify:any`                                    | Pencegahan `any` eksplisit dan hasil inferensi                |
| `npm run knip` dan `npm run knip:strict`                | Knip mode biasa dan ketat tanpa suppression                   |
| `npm run test:ci-impact` dan `npm run test:ci-policy`   | Tes pemilih dampak, kebijakan approval, dan verifier          |
| `npm run test:unit` dan `npm run test:integration`      | Unit test dan integrasi database terpisah                     |
| `npm run verify:compose`                                | Konfigurasi gabungan dan mandiri menggunakan berkas contoh    |
| `npm run ci:build-plan`                                 | Target build unik dari Compose root dan AI Plane              |
| `npm run build`                                         | Build image melalui Compose                                   |
| `npm run verify`                                        | Orkestrasi lokal seluruh pemeriksaan, tes, build, dan Compose |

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
- typescript-eslint dan parser `8.64.0`
- Prettier `3.10.2`
- Knip `6.57.0`
- `@darraghor/eslint-plugin-nestjs-typed` `7.2.5`
- `class-validator` `0.14.3`
- Node.js `22.24.0` dan npm 10.x

Konfigurasi ESLint bersama berada di `eslint.config.mjs` di root monorepo.
Berkas TypeScript/TSX memakai `strictTypeChecked` dengan `projectService` dan
`noInlineConfig`. Berkas JavaScript/MJS/CJS di root, skrip, dan konfigurasi
memakai aturan `recommended` dengan cakupan root. Workspace Next.js memakai
aturan Next.js/React, workspace Vite memakai aturan React, React Hooks, dan
React Refresh, sedangkan tujuh workspace NestJS memakai
`flatRecommended` dan `flatNoSwagger` dari
`@darraghor/eslint-plugin-nestjs-typed`. Kelas kosong di berkas `.module.ts`
wajib memakai dekorator `Module` dari `@nestjs/common`.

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
`systems/ai-plane/ruff.toml` memakai `select = ["ALL"]`, `target-version = "py313"`,
dan `line-length = 100`. Lihat pengecualian di
[konfigurasi Ruff](systems/ai-plane/ruff.toml). API Platform, PPID, Dukcapil, dan
DPMPTSP menggunakan TypeScript dengan NestJS.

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

Konfigurasi di `.sqlfluff` memakai dialek `postgres`, templater `raw`, dan
`rules = all`, dengan pengecualian konflik format dan kapitalisasi yang
tercantum di [konfigurasi SQLFluff](.sqlfluff).
`large_file_skip_byte_limit = 0` agar berkas SQL besar tetap diperiksa.
`.sqlfluffignore` mengecualikan output build dan dependency.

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
