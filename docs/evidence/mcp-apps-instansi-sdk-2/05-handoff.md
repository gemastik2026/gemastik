# Serah terima MCP Apps Instansi SDK 2

## Lokasi dan riwayat

- Worktree: `C:\Users\faishal\Documents\gemastik-mcp-apps`
- Branch: `fitur/mcp-apps-sdk-2`
- Basis bersama: `64a34d5`
- Commit kode yang diuji: `b369b2499d5931d214e4a16554c8fe10ebe3c85c`
- Commit dokumentasi/bukti: `7249fdbea9292b33718e97a46dc0704ad7b8e0b5`
- `main` sudah bergerak satu commit sejak basis: `40e13c6 feat(ppid-web): redesign admin shell with collapsible workspace sidebar` (bukan bagian sesi ini).
- Berkas yang hanya berubah di `main` sejak basis: lihat keluaran `git diff --name-only HEAD...main` di bawah.

```
$ git log --oneline main..HEAD
7249fdb docs(mcp-apps): record complete stage 0-6 verification evidence
b369b24 test(mcp-apps): prove SDK 2 lifecycle, new connections, and read apps
766d341 docs: tick isolated compose and read-app switch criteria
583a247 docs: add final handoff and verification status
0279ec4 docs: record live 12-service acceptance and docker blocker
49f826f chore: format acceptance harness
3a10d2a feat(ppid): return parent objections with ticket status and record live acceptance
2d88816 chore(mcp-apps): isolate acceptance ports and format changed files
46cd30d test(mcp-apps): cover reconciliation, read adapter, and isolated acceptance
1f65538 feat(mcp-apps): share schema-driven apps and add eight submission plus four read views
1af0f41 feat(mcp): migrate all MCP workspaces to SDK 2.x

$ git diff --name-only HEAD...main
systems/ppid/web/src/components/admin/collection-shell.tsx
systems/ppid/web/src/components/admin/collection-tabs.tsx
systems/ppid/web/src/components/admin/page-header.tsx
systems/ppid/web/src/components/app-header.tsx
systems/ppid/web/src/components/app-sidebar.tsx
systems/ppid/web/src/components/brand.tsx
systems/ppid/web/src/components/ui/sidebar.tsx
systems/ppid/web/src/contexts/QueueSummaryContext.tsx
systems/ppid/web/src/index.css
systems/ppid/web/src/layouts/LayoutSidebar.tsx
systems/ppid/web/src/lib/sidebarData.ts
systems/ppid/web/src/pages/admin/AdminApplicationDetailPage.tsx
systems/ppid/web/src/pages/admin/AdminApplicationsPage.tsx
systems/ppid/web/src/pages/admin/AdminDashboardPage.tsx
systems/ppid/web/src/pages/admin/AdminObjectionDetailPage.tsx
systems/ppid/web/src/pages/admin/AdminObjectionsPage.tsx
systems/ppid/web/src/pages/loginPage.tsx
systems/ppid/web/src/test/setup.ts
systems/ppid/web/tests/admin-components.test.tsx
systems/ppid/web/tests/sidebar-layout.test.tsx
```

Perubahan pada `package.json`, `package-lock.json`, Compose, Dockerfile, dan kontrak ada di `git diff --stat main...HEAD` (135 berkas, +7019/-1149). Titik temu utama: penambahan workspace `packages/mcp-apps`, dependensi MCP 2.x, Dockerfile tiga MCP server, kontrak PPID/Dukcapil/DPMPTSP, dan endpoint rekonsiliasi API instansi.

## Versi paket

- `@modelcontextprotocol/client` 2.5.0
- `@modelcontextprotocol/server` 2.5.0
- `@modelcontextprotocol/core` 2.5.0
- `@modelcontextprotocol/node` 2.1.2
- `@modelcontextprotocol/ext-apps` 2.0.4
- Node 22.24.0 / npm 10.9.9 (portabel di `.data/tooling`, tidak mengubah runtime global)

## Hasil 12 layanan (transport MCP nyata)

Bukti: `acceptance-12-layanan.json`. Ringkasan: **14 checks passed, 0 failed**.

| Instansi | Layanan | Bukti |
| --- | --- | --- |
| PPID | Permohonan Informasi | tiket `002/PPID/XII/2026`, percobaan kedua `duplicate` |
| PPID | Keberatan Informasi | tiket `002/KBR/XII/2026`, induk tervalidasi, tanpa lampiran |
| PPID | Informasi Publik | pencarian + statistik (`total=2`) |
| PPID | Status PPID | tiket induk dan keberatan anak terbaca bersamaan |
| Dukcapil | KTP Elektronik | tiket `DKP-2026-C5AAF999`, `duplicate` |
| Dukcapil | Akta Kelahiran | tiket `DKP-2026-60978F3E`, `duplicate` |
| Dukcapil | Pindah Domisili | tiket `DKP-2026-D767186B`, `duplicate` |
| Dukcapil | Status Pengajuan | daftar tiket + paginasi |
| DPMPTSP | Rekomendasi Penelitian | tiket `DPM-2026-11A5E8DE`, `duplicate` |
| DPMPTSP | Izin Reklame | tiket `DPM-2026-30DD1874`, `duplicate` |
| DPMPTSP | Izin Tenaga Kesehatan | tiket `DPM-2026-6D2948F6`, `duplicate` |
| DPMPTSP | Status Pengajuan | tiga tiket dapat dibuka per tiket; NIK menampilkan izin NIK terkait |

Empat layanan baca tidak membuat operasi atau transaksi baru; pengujian unit
`read-app-mcp-adapter.test.ts` memastikan koneksi adaptor hanya mengekspos
`read_app_state` dan resource `ui://`.

## Perintah verifikasi yang lulus

```
npm run lint
npm run typecheck
npm run format:check
npm run lint:python
npm run format:check:python
npm run lint:sql
npm run lint:docker
npm run verify:layout
npm run verify:ppid-mcp-cutover
npm run verify:dockerfiles
npm run verify:compose
npm run test --workspace @gemastik/mcp-apps          # 7
npm run test --workspace @gemastik/ppid-mcp-server  # 138 (3 dilewati)
npm run test --workspace @gemastik/dukcapil-mcp-server # 18
npm run test --workspace @gemastik/dpmptsp-mcp-server  # 16
npm run test --workspace @gemastik/dukcapil-api        # 27
npm run test --workspace @gemastik/dpmptsp-api         # 28
npm run test --workspace @gemastik/platform-api        # 105 (18 dilewati)
npm run test --workspace @gemastik/platform-web        # 821 (2 dilewati)
npm run test:acceptance-12                             # 14 checks, 0 failed
node scripts/acceptance-mcp-instansi.mjs               # 24 checks, 0 failed
node scripts/acceptance-browser-formulir-ppid.mjs      # 11/11
node scripts/acceptance-browser-status-ppid.mjs        # 5/5
node scripts/acceptance-browser-read-app.mjs           # 5/5 desktop + sempit
node scripts/acceptance-browser-matrix.mjs             # 25/25, 12 layanan x 2 ukuran
npm run test:ppid-cross-plane                          # 3/3, discovery 12 tool
```

## Hambatan dan cara mengulang

1. **`npm ci` di host Windows** tidak dapat membangun `better-sqlite3` 12.11.1
   tanpa Visual Studio. Instalasi host memakai `npm ci --ignore-scripts` lalu
   prebuild resmi Node ABI 127 dipulihkan; query SQLite in-memory lulus. Di image
   `node:22-bookworm`, `npm ci` normal berhasil.
2. **Build Docker sempat gagal karena jaringan** saat banyak `npm ci` berjalan
   paralel. Build diulang dengan `COMPOSE_BAKE=false` dan `COMPOSE_PARALLEL_LIMIT=1`
   sampai seluruh image selesai dan `npm run verify` lulus.

## Cara mengulang

```
$env:COMPOSE_PROJECT_NAME = 'gemastik-mcp-apps'
docker compose -p gemastik-mcp-apps -f compose.yml -f compose.dev.yml `
  -f .data/compose.mcp-apps.yml --env-file .env up -d --build
npm run seed:mcp-connections
npm run verify
npm run test:ppid-cross-plane
npm run test:instansi-cross-plane
node scripts/acceptance-mcp-instansi.mjs
node scripts/acceptance-mcp-12-layanan.mjs
node scripts/acceptance-sdk2-lifecycle.mjs
node scripts/acceptance-new-connection.mjs
node scripts/acceptance-browser-formulir-ppid.mjs
node scripts/acceptance-browser-read-app.mjs
node scripts/acceptance-browser-read-navigation.mjs
node scripts/acceptance-browser-status-handoff.mjs
node scripts/acceptance-security-resilience.mjs
node scripts/acceptance-browser-matrix.mjs
```

## Status goal

Tahap 0â€“6 selesai dengan bukti yang tersimpan di
`docs/evidence/mcp-apps-instansi-sdk-2/`. Matriks 12 layanan lulus pada desktop dan
layar sempit, delapan pengajuan menghasilkan tepat satu tiket per operasi, empat
aplikasi baca tidak membuat transaksi, dan koneksi baru dapat dibuka tanpa perubahan
kode Gov-Agent. Tidak ada merge ke `main`, push, atau deploy.
