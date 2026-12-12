# Progres MCP Apps Instansi SDK 2

Branch: `fitur/mcp-apps-sdk-2` Â· Basis: `64a34d5` Â· Worktree: `C:\Users\faishal\Documents\gemastik-mcp-apps`

Catatan ini mencatat perintah, hasil, hambatan, dan langkah berikutnya per tahap. Item baru
ditandai selesai setelah perintahnya dijalankan dan hasilnya terlihat. Pengujian yang dilewati
tidak pernah dicatat sebagai lulus.

## Tahap 0 Â· Isolasi pekerjaan dan pengujian

### Sesi awal

```
$ git rev-parse --show-toplevel && git branch --show-current && git status --short --branch
C:/Users/faishal/Documents/gemastik-mcp-apps
fitur/mcp-apps-sdk-2
## fitur/mcp-apps-sdk-2
$ git log -3 --oneline
1d7d709 docs: define isolated MCP Apps SDK 2 goal and verification handoff
c2440ee docs: plan MCP Apps SDK 2 rollout in isolated worktrees
64a34d5 feat(gov-agent): harden PPID form delivery and MCP flow
$ git worktree list
C:/Users/faishal/Documents/gemastik                64a34d5 [main]
C:/Users/faishal/Documents/gemastik-admin-instansi 9cb77c3 [fitur/admin-instansi] prunable
C:/Users/faishal/Documents/gemastik-mcp-apps       1d7d709 [fitur/mcp-apps-sdk-2]
C:/Users/faishal/Documents/gemastik-tanpa-supabase a2600a2 [refactor/platform-tanpa-supabase] prunable
```

Worktree lain tidak disentuh. `git status --short` bersih saat sesi dimulai, tidak ada penulis
lain yang aktif di worktree ini.

### Runtime terisolasi

Node 22 dan npm 10 dipasang portabel di bawah `.data/tooling` (diabaikan Git) tanpa mengubah
runtime global mesin (global tetap Node 24 / npm 11 untuk sesi lain).

```
$ .data/tooling/node-v22.24.0-win-x64/node.exe --version
v22.24.0
$ .data/tooling/node-v22.24.0-win-x64/npm.cmd --version
10.9.9
```

Setiap perintah npm pada sesi ini memakai prefiks `PATH=.data/tooling/node-v22.24.0-win-x64`
sehingga `node`/`npm` yang dipanggil adalah versi 22/10.

### Compose terisolasi

- `.env` lokal berisi kredensial uji dan port bebas (diabaikan Git).
- `.data/compose.mcp-apps.yml` menimpa `networks.default.name` menjadi
  `gemastik-mcp-apps_default`, mengganti volume PostgreSQL/SeaweedFS dengan nama khusus proyek,
  dan memakai `ports: !override` untuk seluruh port tetap.
- Port host: web 13000, API 14000, PostgreSQL 15432, SeaweedFS 18333, PPID DB 15433,
  PPID API 18000, PPID web 15173, PPID MCP 18001, Dukcapil API 18100, Dukcapil MCP 18101,
  DPMPTSP API 18200, DPMPTSP MCP 18201.

```
$ $env:COMPOSE_PROJECT_NAME='gemastik-mcp-apps'
$ docker compose -p gemastik-mcp-apps -f compose.yml -f compose.dev.yml \
    -f .data/compose.mcp-apps.yml --env-file .env config --quiet
(exit 0)
$ ... config --format json | ...
network=gemastik-mcp-apps_default
platform_postgres_data -> gemastik-mcp-apps_platform_postgres
platform_seaweedfs_data -> gemastik-mcp-apps_platform_seaweedfs
platform-web: 13000:3000
platform-api: 14000:4000
platform-db: 15432:5432
platform-seaweedfs-s3: 18333:8333
ppid-api: 18000:8000
ppid-db: 15433:5432
ppid-web: 15173:5173
ppid-mcp-server: 18001:8001
dukcapil-api: 18100:8000
dukcapil-mcp-server: 18101:8101
dpmptsp-api: 18200:8000
dpmptsp-mcp-server: 18201:8201
```

### AI Plane

Tunnel AI Plane milik sesi lain sudah aktif pada `127.0.0.1:21434` (Ollama), `127.0.0.1:19621`
(LightRAG), dan `127.0.0.1:13002` (Firecrawl). Sesi ini hanya memakai endpoint tersebut; tidak
mengubah layanan `ai-server`, tidak menutup tunnel agen lain, dan tidak menghapus volume bersama.

### Bukti pendukung

- `docs/evidence/mcp-apps-instansi-sdk-2/00-compose-config.txt` â€” keluaran `docker compose config`
  yang sudah disaring (tanpa rahasia).

## Tahap 2-5 · Komponen bersama, delapan pengajuan, sesi aplikasi baca

### Paket bersama `packages/mcp-apps`

- Workspace baru berisi:
  - `contract.ts` (metadata `gov.gemastik/form` dan `gov.gemastik/mcpApp`, pembuat `payload` schema dan document policy),
  - `server.ts` (registrasi opener/resource melalui `registerAppTool`/`registerAppResource` dari ext-apps 2.0.4),
  - `ui-generated.ts` (HTML mandiri hasil Vite + `vite-plugin-singlefile` untuk form, status, dan pencarian),
  - `Dockerfile` build/test terisolasi.
- `npm run build:ui --workspace @gemastik/mcp-apps` menghasilkan tiga dokumen HTML mandiri lalu menulis `src/ui-generated.ts`.
- `npm run test --workspace @gemastik/mcp-apps` membuktikan opener hanya membaca, resource bermime `text/html;profile=mcp-app`, dan `payload` schema mempertahankan NIK sebagai teks.

### Layanan instansi

- PPID: formulir permohonan dan keberatan memakai HTML bersama; dua opener formulir, satu opener Informasi Publik (`search`), dan satu opener Status (`status`).
- Dukcapil/DPMPTSP: enam layanan pengajuan memakai `payload` schema eksplisit dari `fields`, metadata formulir dari `fields`/`documents`, opener per layanan, dan opener status.
- Setiap submit tool membawa `gov.gemastik/validationTool`, `gov.gemastik/reconcileTool`, `gov.gemastik/documentPolicy`, `gov.gemastik/review`, `gov.gemastik/form`, `gov.gemastik/formUiResource`, dan `gov.gemastik/mcpApp`.
- API Dukcapil dan DPMPTSP mendapat endpoint `/:serviceCode/reconcile` berbasis `Idempotency-Key`; tool `reconcile_<service>` mengembalikan `data.items[].ticket_number` agar platform dapat memulihkan tiket tanpa pengajuan baru.

### Host Gov-Agent

- `McpAppSessionService` mengikat sesi aplikasi baca ke cookie warga, percakapan, layanan aktif, revisi/digest skill, koneksi, dan tool yang diberikan. Tidak ada draf atau tool transaksi pada sesi ini.
- `ReadAppMcpController` menyajikan `read_app_state` (visibility `app`) dan resource `ui://` pada koneksi adaptor yang sama.
- `ReadAppFrame` memakai AppBridge + iframe `sandbox="allow-scripts"`, CSP tertutup, dan hanya meneruskan tool yang ditemukan dengan visibility `app`.
- `conversationView.mcpApp` memberi tahu UI untuk menampilkan tab Status/Informasi tanpa bergantung pada sakelar formulir.

### Hasil pengujian saat ini

- `@gemastik/mcp-apps`: 7 lulus.
- `@gemastik/ppid-mcp-server`: 138 lulus, 3 dilewati (tes integrasi API nyata).
- `@gemastik/dukcapil-mcp-server`: 18 lulus.
- `@gemastik/dpmptsp-mcp-server`: 16 lulus.
- `@gemastik/platform-api`: 104 lulus, 18 dilewati (integrasi DB).
- `@gemastik/platform-web`: 821 lulus, 2 dilewati.

## Tahap 3 dan 5 · Verifikasi lintas proses 12 layanan

Docker Desktop berhenti merespons (`500 Internal Server Error` pada
`/v1.55/version` dan `/containers/json`) setelah proses build gabungan. Untuk
tetap memverifikasi transaksi tanpa menyentuh stack agen lain, layanan instansi
dijalankan langsung dari hasil build:

- PPID API `127.0.0.1:28000` dengan PostgreSQL 19 tertanam (`.data/pg-embed`, port 15433).
- PPID MCP `127.0.0.1:28001`.
- Dukcapil API `127.0.0.1:18100`, MCP `127.0.0.1:18101` (SQLite `.data/dukcapil-test.db`).
- DPMPTSP API `127.0.0.1:18200`, MCP `127.0.0.1:18201` (SQLite `.data/dpmptsp-test.db`).

```
$ ACCEPTANCE_SKIP_PPID=0 PPID_API_BASE=http://127.0.0.1:28000 \
    PPID_MCP_BASE=http://127.0.0.1:28001 node scripts/acceptance-mcp-12-layanan.mjs
PASS PPID Permohonan Informasi: satu tiket per operasi — ticket=002/PPID/XII/2026 status=duplicate
PASS PPID Keberatan Informasi: induk tervalidasi tanpa lampiran — ticket=002/KBR/XII/2026
PASS PPID Informasi Publik: pencarian dan statistik tersedia — items=0 total=2
PASS PPID Status: tiket induk dan keberatan terbaca — items=information_request,objection
PASS PPID rekonsiliasi mengembalikan tiket semula — items=1
PASS Dukcapil KTP Elektronik: satu tiket per operasi — ticket=DKP-2026-C5AAF999 status=duplicate
PASS Dukcapil Akta Kelahiran: satu tiket per operasi — ticket=DKP-2026-60978F3E status=duplicate
PASS Dukcapil Pindah Domisili: satu tiket per operasi — ticket=DKP-2026-D767186B status=duplicate
PASS Dukcapil Status Pengajuan: tiket dan paginasi — total=12
PASS Dukcapil rekonsiliasi kunci tak dikenal tidak membuat tiket — items=0
PASS DPMPTSP Rekomendasi Penelitian: satu tiket per operasi — ticket=DPM-2026-11A5E8DE status=duplicate
PASS DPMPTSP Izin Reklame: satu tiket per operasi — ticket=DPM-2026-30DD1874 status=duplicate
PASS DPMPTSP Izin Tenaga Kesehatan: satu tiket per operasi — ticket=DPM-2026-6D2948F6 status=duplicate
PASS DPMPTSP Status Pengajuan: rincian izin milik warga — tickets=3 nik=4

SUMMARY 14 passed, 0 failed
```

Bukti JSON: `docs/evidence/mcp-apps-instansi-sdk-2/acceptance-12-layanan.json`.
Setiap pengajuan mengirim idempotency key yang sama dua kali; hanya satu tiket
yang tercatat dan percobaan kedua mengembalikan `duplicate`. PPID status kini
mengembalikan tiket induk beserta keberatan anaknya.

## Hambatan lingkungan

- Docker Desktop sempat menolak API setelah build gabungan dan build paralel
  sempat gagal karena `npm ci` di dalam image kehabisan jaringan. Build diulang
  dengan `COMPOSE_BAKE=false` dan `COMPOSE_PARALLEL_LIMIT=1`; percobaan ketiga
  menyelesaikan seluruh image dan `npm run verify`.
- `npm ci` di host Windows gagal membangun `better-sqlite3` 12.11.1 tanpa Visual
  Studio. Instalasi host dijalankan sebagai `npm ci --ignore-scripts`, lalu prebuild
  resmi Node ABI 127 dipulihkan dari backup dan diuji dengan query in-memory.
  Build Docker (`node:22-bookworm`) menjalankan `npm ci` normal.

## Tahap 1, 2, dan 5 - Bukti tambahan yang diminta checklist

- Tahap 1: `node scripts/acceptance-sdk2-lifecycle.mjs` **28/28**. Mencakup
  discovery ketiga server, resource UI `text/html;profile=mcp-app`, opener tanpa
  transaksi, panggilan tool, penutupan sesi, pemutusan koneksi saat pengiriman,
  rekonsiliasi/pengiriman ulang dengan kunci yang sama, dan pembacaan status.
- Tahap 2: `node scripts/acceptance-new-connection.mjs` **6/6**. Koneksi baru
  dibuat lewat API admin, didiscovery, skill aktif, lalu Gov-Agent membuka layanan
  dengan nama instansi berbeda tanpa perubahan kode. Bukti: `08-new-connection.json`.
- Tahap 5: `node scripts/acceptance-browser-read-navigation.mjs` **11/11** dan
  `acceptance-browser-status-handoff.mjs` **3/3**. Mencakup pencarian, muat ulang,
  navigasi halaman, keyboard Enter, perpindahan pengajuan ke status, dan nol
  draf/transaksi baru.

## Tahap 6 - Verifikasi browser dan penerimaan ulang

Docker Desktop dipulihkan dengan `docker desktop restart`. Setelah pulih, ketiga
koneksi MCP didiscovery ulang dan seluruh container stack `gemastik-mcp-apps`
kembali sehat. Build gabungan yang menyalakan banyak `npm ci` paralel membuat
Docker Desktop berhenti merespons; build diulang dengan `COMPOSE_BAKE=false` dan
`COMPOSE_PARALLEL_LIMIT=1`.

Pengujian yang lulus:

- `node scripts/acceptance-mcp-instansi.mjs` — **24 passed, 0 failed**. Bukti:
  `platform-acceptance.json`.
- `node scripts/acceptance-browser-formulir-ppid.mjs` — **11/11** pada desktop
  dan layar sempit. Bukti: `browser-formulir-ppid.json`, `browser-formulir-*.png`.
- `node scripts/acceptance-browser-status-ppid.mjs` - **5/5** pada bukti AI Plane
  sebelumnya. Untuk menghindari ketergantungan AI, jalur yang sama diuji ulang
  deterministik lewat `acceptance-browser-status-handoff.mjs` **3/3**. Bukti:
  `browser-status-ppid.json`, `11-status-handoff.json`.
- `node scripts/acceptance-browser-read-app.mjs` — **5/5** pada desktop dan layar
  sempit, tanpa operasi baru. Bukti: `browser-read-app.json`,
  `read-app-status-desktop.png`, `read-app-status-narrow.png`.
- `node scripts/acceptance-browser-matrix.mjs` - **29/29 checks**: 12 baris layanan,
  masing-masing desktop dan layar sempit, pemeriksaan jumlah opener, dan empat
  pemeriksaan aplikasi baca tanpa draf/transaksi. Bukti: `matrix/matrix.json` dan
  24 tangkapan layar di `matrix/`.
- `node scripts/acceptance-sdk2-lifecycle.mjs` - **28/28**: discovery, resource,
  penutupan sesi, koneksi diputus saat operasi, pemulihan, dan tiket yang sama.
- `node scripts/acceptance-new-connection.mjs` - **6/6**: koneksi baru disetujui,
  ditemukan, dan dibuka tanpa cabang nama instansi.
- `node scripts/acceptance-browser-read-navigation.mjs` - **11/11**: pencarian,
  muat ulang, navigasi halaman, desktop + sempit, tanpa draf/transaksi baru.
- `node scripts/acceptance-security-resilience.mjs` - **8/8**: isolasi sesi,
  penolakan tool, keyboard, fallback resource, dan log bebas data sensitif.
- `node scripts/test-instansi-cross-plane.mjs` - **3/3**: Dukcapil dan DPMPTSP
  menulis tepat satu tiket per kunci idempotensi ke database SQLite terpisah.
- `node scripts/acceptance-browser-status-handoff.mjs` - **3/3**: tawaran Status
  PPID diterima tanpa lookup baru, lalu tiket yang sama terbaca di aplikasi.

Perbaikan yang diperlukan agar pengujian browser lulus:

- Formulir read-app tidak lagi memakai submit form HTML karena iframe
  `sandbox="allow-scripts"` memblokir form submission. Tombol menjadi
  `type="button"` dan Enter ditangani eksplisit.
- Read-app menunggu `app.connect()` selesai sebelum render agar panggilan pertama
  `read_app_state` tidak hilang.
- `ReadAppFrame` menyimpan `onFallback` di ref agar pergantian tab tidak
  memutus dan mengulang koneksi MCP.
- Prompt status memakai tiket resmi terakhir dari percakapan tanpa meminta nomor
  tiket lagi.
- Test integrasi PPID memperbarui daftar tool menjadi 12 setelah opener aplikasi
  baca ditambahkan.
- `npm run test:ppid-cross-plane` lulus 3/3; `nest` disediakan lewat shim
  `.data/bin/nest.cmd` karena `npm ci --ignore-scripts` di host tidak membuat
  `node_modules/.bin`. Bukti: `13-ppid-cross-plane.txt`.

Rincian lengkap: `06-stage6-verification.md`.
