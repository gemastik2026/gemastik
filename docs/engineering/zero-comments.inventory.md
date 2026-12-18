# Inventaris awal zero-comments

Inventaris berasal dari `git ls-tree -rz --name-only
854d135babc8fb47477885f721c0cdd2d5249d5d`. Ada 1.182 berkas terlacak pada SHA
awal. Pemilik wilayah dan hasil pengujian dicatat di
[bukti penerapan](zero-comments.evidence.md). Rincian keputusan klasifikasi
ada di [validator](../../scripts/verify-comments.mjs) dan
[parser Python](../../scripts/verify_comments.py).

| Kelompok                              | Jumlah awal | Parser atau klasifikasi                                    |
| ------------------------------------- | ----------: | ---------------------------------------------------------- |
| TypeScript dan TSX (.ts, .tsx, .mts)  |         819 | TypeScript ESLint                                          |
| JavaScript (.js, .mjs)                |          66 | TypeScript ESLint                                          |
| Python                                |          73 | Python tokenize dan AST                                    |
| PostgreSQL                            |          30 | Lexer SQLFluff dan pemindaian isi fungsi                   |
| Bash, Bats                            |           8 | Tree-sitter Bash                                           |
| Dockerfile                            |          13 | Dockerfile AST dan interpreter tertanam                    |
| YAML                                  |          14 | YAML CST serta blok skrip yang dapat dieksekusi            |
| JSON                                  |          62 | JSON dan scanner TypeScript untuk konfigurasi              |
| HTML dan CSS                          |           6 | Parse5, PostCSS dan TypeScript ESLint untuk skrip tertanam |
| Gherkin                               |           6 | Parser Gherkin                                             |
| PlantUML                              |           6 | Pemindaian komentar dengan pembeda string                  |
| TOML                                  |           2 | TOMLKit dan Tree-sitter TOML                               |
| Patch                                 |           1 | Unified diff dan parser bahasa target                      |
| `.env`, `.env.example` dan variasinya |          10 | Pemindaian komentar dengan pembeda string dan nilai        |
| Dotfile ignore, atribut Git, SQLFluff |          11 | Sintaks komentar konfigurasi                               |
| Konfigurasi `.conf`                   |           1 | Pemindaian komentar dengan pembeda string                  |
| Requirements `.in`, `.lock`           |           3 | Sintaks requirements                                       |
| Template JSON                         |           1 | JSON                                                       |
| Markdown                              |          24 | Dokumentasi                                                |
| PNG, PDF, DOCX, XLSX, PPTX, DB        |          15 | Biner                                                      |
| Berkas tanpa ekstensi                 |          11 | Penanda direktori kosong atau fixture dokumen literal      |

Kode hasil generator yang dilacak Git meliputi
`packages/mcp-apps/src/ui-generated.ts`, lockfile Python untuk adapter AI
dan MinerU, serta `package-lock.json`. Format generator tetap tunduk pada
pemindaian, termasuk HTML, CSS dan JavaScript yang tersimpan sebagai literal
TypeScript. Generator UI dan lockfile Python memiliki pemeriksaan reproduksi.

Berkas baru sesudah SHA awal, termasuk `scripts/ai-plane-release`,
`CODEOWNERS`, JSONL dan NDJSON, dipindai sesuai sintaks masing-masing.
Format yang belum dikenali gagal secara eksplisit. Dua fixture dokumen tanpa
ekstensi di API DPMPTSP diklasifikasikan sebagai data literal dengan daftar
path yang terbatas. Berkas `.gitkeep` hanya lolos apabila kosong.
